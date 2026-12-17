// YouTube over SABR (plan 081, docs/research/09) in the offscreen document: the stream protocol
// the YouTube player itself speaks, through googlevideo's SabrStream — the chosen video and audio
// itags fetched at network speed, nothing played, nothing reloaded. The page supplied the inputs
// (stream URL, ustreamer config, formats, and its own last SABR request, whose protobuf carries
// the client info and the PO token). Each track streams into its own spool file; the segmented
// engine then reads them as the `sabr:video` / `sabr:audio` pieces and remuxes as usual.
import type { SabrInputs } from '@downloader-extension/core/segments';
import { VideoPlaybackAbrRequest } from 'googlevideo/protos';
import { SabrStream } from 'googlevideo/sabr-stream';
import type { Spool } from './spool.ts';

export interface SabrFiles {
  video?: File;
  audio?: File;
}

const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toBase64 = (b: Uint8Array) => {
  let out = '';
  for (let i = 0; i < b.length; i += 0x8000)
    out += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(out);
};

/** Client info and PO token from the player's own request body. */
export function fromPlayerRequest(body?: string): {
  clientInfo?: Record<string, unknown>;
  poToken?: string;
} {
  if (!body) return {};
  try {
    const req = VideoPlaybackAbrRequest.decode(fromBase64(body));
    const ctx = req.streamerContext;
    const out: { clientInfo?: Record<string, unknown>; poToken?: string } = {};
    if (ctx?.clientInfo) out.clientInfo = ctx.clientInfo as unknown as Record<string, unknown>;
    if (ctx?.poToken?.length) out.poToken = toBase64(ctx.poToken);
    return out;
  } catch {
    return {};
  }
}

type Header = { startMs?: string; durationMs?: string };
type InitFormat = {
  formatKey?: string;
  formatInitializationMetadata?: { endSegmentNumber?: string; durationMs?: string };
  downloadedSegments?: Map<
    number,
    { segmentNumber: number; durationMs?: string; mediaHeader?: Header }
  >;
  lastMediaHeaders?: unknown[];
};
type StateLike = {
  initializedFormats?: {
    downloadedSegments?:
      | Map<number, { mediaHeader?: Header }>
      | [number, { mediaHeader?: Header }][];
  }[];
};

const segmentsOf = (f: NonNullable<StateLike['initializedFormats']>[number]) =>
  f.downloadedSegments instanceof Map
    ? [...f.downloadedSegments.values()]
    : (f.downloadedSegments ?? []).map(([, s]) => s);

/** A resumable state like SabrStream.getState(), built from the formats it initialised. */
function stateOf(formats: InitFormat[], durationMs: number, reached: number): unknown {
  return {
    durationMs,
    requestNumber: 0,
    activeSabrContexts: [],
    sabrContextUpdates: [],
    cachedBufferedRanges: [],
    initializedFormats: formats.map((f) => ({
      formatKey: f.formatKey,
      formatInitializationMetadata: f.formatInitializationMetadata,
      downloadedSegments: [...(f.downloadedSegments ?? new Map()).entries()],
      lastMediaHeaders: f.lastMediaHeaders ?? [],
    })),
    playerTimeMs: String(reached),
  };
}

/** One line on what the stream really fetched, for the job's diagnostics. */
function summary(formats: InitFormat[], stream: unknown): string {
  const dur = (stream as { durationMs?: number }).durationMs;
  return `${formats
    .map((f, i) => {
      const segs = [...(f.downloadedSegments?.values() ?? [])];
      const end = reachedMs({ initializedFormats: [f] });
      const sum = segs.reduce((n, s) => n + Number(s.durationMs ?? 0), 0);
      // The stream leaves formatKey empty (seen 2026-10-05): name the format by its place.
      return `${f.formatKey || `format ${i + 1}`}: ${segs.length}/${f.formatInitializationMetadata?.endSegmentNumber ?? '?'} segments, ends ${end ?? '?'} ms, sum ${sum} ms`;
    })
    .join('; ')}; stream duration ${dur ?? '?'} ms`;
}

/** Where the fetched media really ends: each format's last segment end, the earliest of them, ms. */
export function reachedMs(state: StateLike): number | undefined {
  let reached: number | undefined;
  for (const f of state.initializedFormats ?? []) {
    let end: number | undefined;
    for (const seg of segmentsOf(f)) {
      const h = seg.mediaHeader;
      if (h?.startMs === undefined || h.durationMs === undefined) continue;
      const e = Number(h.startMs) + Number(h.durationMs);
      if (Number.isFinite(e)) end = end === undefined ? e : Math.max(end, e);
    }
    if (end !== undefined) reached = reached === undefined ? end : Math.min(reached, end);
  }
  return reached;
}

/**
 * Fetches the chosen tracks into spool files. `fetchFor` is the network (it makes sure the
 * header rule covers each host first); `onBytes` reports progress as bytes arrive.
 */
export async function fetchSabr(
  inputs: SabrInputs,
  o: {
    spool: Spool;
    signal: AbortSignal;
    fetchFor: typeof fetch;
    onBytes: (n: number) => void;
    /** Fresh inputs from the page (a newer PO token), for a resumed attempt. */
    refresh?: () => Promise<Partial<SabrInputs> | undefined>;
    /** A line for the job's diagnostics (resumes, early ends). */
    onNote?: (line: string) => void;
  },
): Promise<SabrFiles> {
  type F = {
    itag: number;
    audioTrackId?: string;
    isDrc?: boolean;
    mimeType?: string;
    bitrate?: number;
  };
  const formats = inputs.formats as F[];
  const pick = (itag?: number, track?: string, drc?: boolean) =>
    itag === undefined
      ? undefined
      : (formats.find(
          (f) => f.itag === itag && (!track || f.audioTrackId === track) && !!f.isDrc === !!drc,
        ) ?? formats.find((f) => f.itag === itag));
  const video = pick(inputs.videoItag);
  const audio = pick(inputs.audioItag, inputs.audioTrackId, inputs.audioDrc);
  // googlevideo needs both formats in every request (its "only" modes sent nothing back, seen on
  // a real video): the track not wanted is the smallest one, fetched and thrown away.
  const smallest = (kind: 'video/' | 'audio/') =>
    formats
      .filter((f) => f.mimeType?.startsWith(kind) && (kind === 'audio/' ? !f.isDrc : true))
      .sort((a, b) => (a.bitrate ?? 0) - (b.bitrate ?? 0))[0];
  const videoFormat = video ?? smallest('video/');
  const audioFormat = audio ?? smallest('audio/');
  if (!videoFormat || !audioFormat) throw new Error('YouTube SABR: the page listed no formats');

  // One file per wanted track, kept open across resumed attempts.
  const outV = video ? await o.spool.output('sabr-video') : undefined;
  const outA = audio ? await o.spool.output('sabr-audio') : undefined;
  const writers = {
    video: outV?.stream.getWriter() as WritableStreamDefaultWriter<Uint8Array> | undefined,
    audio: outA?.stream.getWriter() as WritableStreamDefaultWriter<Uint8Array> | undefined,
  };
  const drain = async (
    body: ReadableStream<Uint8Array>,
    w?: WritableStreamDefaultWriter<Uint8Array>,
  ) => {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (!w || !value) continue;
      o.onBytes(value.byteLength);
      await w.write(value);
    }
  };

  let current = inputs;
  // This attempt's formats, as the stream initialised them: their segment maps outlive it.
  let formats_: InitFormat[] = [];
  let state: unknown;
  let facts = '';
  const MAX_ATTEMPTS = 4;
  for (let attempt = 1; ; attempt++) {
    const { clientInfo, poToken } = fromPlayerRequest(current.requestBody);
    facts = `PO token ${poToken ? 'from the player' : 'missing'}, client ${
      (clientInfo as { clientName?: number } | undefined)?.clientName ?? 'default'
    }, attempt ${attempt}`;
    const config: ConstructorParameters<typeof SabrStream>[0] = {
      fetch: o.fetchFor,
      serverAbrStreamingUrl: current.url,
      videoPlaybackUstreamerConfig: current.ustreamerConfig,
      formats: current.formats as never,
      durationMs: current.durationMs,
      clientInfo: (clientInfo ?? {
        clientName: 1,
        clientVersion: current.clientVersion ?? '2.20251001.00.00',
      }) as never,
    };
    if (poToken) config.poToken = poToken;
    const stream = new SabrStream(config);
    stream.on('formatInitialization', (f) => {
      formats_.push(f as unknown as InitFormat);
    });
    const abort = () => stream.abort();
    o.signal.addEventListener('abort', abort, { once: true });
    try {
      const started = await stream.start({
        videoFormat: videoFormat as never,
        audioFormat: audioFormat as never,
        ...(state ? { state: state as never } : {}),
      });
      await Promise.all([
        drain(started.videoStream, writers.video),
        drain(started.audioStream, writers.audio),
      ]);
      // The stream stops on its own count of downloaded time, a quiet stall stop or a failed
      // retry — none of them an error. A 24-min video came out 66 s short (plan 089): check the
      // segments themselves and resume from where they truly end.
      const want = current.durationMs ?? 0;
      const reached = reachedMs({ initializedFormats: formats_ });
      o.onNote?.(`SABR finished: ${summary(formats_, stream)} (${facts})`);
      if (reached !== undefined && want && reached < want - 2000) {
        if (attempt >= MAX_ATTEMPTS)
          throw new Error(
            `YouTube SABR ended at ${Math.round(reached / 1000)} s of ${Math.round(want / 1000)} s (${facts})`,
          );
        state = stateOf(formats_, want, reached);
        formats_ = [];
        continue;
      }
      break;
    } catch (e) {
      if (o.signal.aborted) throw e;
      const message = String((e as Error).message ?? e);
      // Stalls and attestation refusals clear with a newer token: resume where it stopped.
      if (attempt >= MAX_ATTEMPTS || !o.refresh || !/stall|attestation|reload/i.test(message))
        throw new Error(`${message} (${facts})`);
      try {
        state = stream.getState();
      } catch {
        state = undefined;
      }
      const fresh = await o.refresh();
      if (!fresh) throw new Error(`${message} (${facts}; no fresh inputs)`);
      current = { ...current, ...fresh };
    } finally {
      o.signal.removeEventListener('abort', abort);
    }
  }
  if (o.signal.aborted) throw o.signal.reason;
  await writers.video?.close();
  await writers.audio?.close();
  const v = outV ? await outV.file() : undefined;
  const a = outA ? await outA.file() : undefined;
  if (video && !v?.size) throw new Error(`YouTube SABR sent no video (${facts})`);
  if (audio && !a?.size) throw new Error(`YouTube SABR sent no audio (${facts})`);
  const files: SabrFiles = {};
  if (v) files.video = v;
  if (a) files.audio = a;
  return files;
}
