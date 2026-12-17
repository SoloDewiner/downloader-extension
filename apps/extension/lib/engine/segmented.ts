// Segmented downloads (HLS/DASH, plan 008) in the offscreen document: core's downloadSegmented
// does planning, fetch order and remux; this file gives it our network layer, reports
// progress to IndexedDB, spools pieces and the output to disk (spool.ts, plan 024), keeps
// fetched pieces across a pause, and hands the file back.
import type { Job } from '@downloader-extension/core';
import type { SabrInputs } from '@downloader-extension/core/segments';
import {
  downloadSegmented,
  fetchSubtitles,
  type Piece,
  PieceStore,
  streamTarget,
} from '@downloader-extension/core/segments';
import { patchJob } from './db.ts';
import type { FromOffscreen } from './messages.ts';
import { fetchBytes } from './net.ts';
import { fetchSabr, type SabrFiles } from './sabr.ts';
import { clearSpool, type Spool, spoolOf } from './spool.ts';

// Subtitle files are handed to Chrome as plain bytes: a `text/plain` blob is renamed by Chrome
// to ".txt" whatever name we ask for (seen in the owner's Chrome, plan 097).
const SUBTITLE_TYPE = 'application/octet-stream';

const running = new Map<string, AbortController>();
/** Live recordings: aborting this one ends capture and saves (the other one cancels). */
const finishing = new Map<string, AbortController>();
/** Pieces kept across a pause, so resume fetches only what is missing. */
const kept = new Map<string, PieceStore>();
const send = (m: FromOffscreen) => browser.runtime.sendMessage(m).catch(() => undefined);

export async function startSegmented(
  job: Job,
  opts: { connections: number; perHost: number; retries: number },
): Promise<void> {
  if (running.has(job.id) || !job.stream) return;
  const ctrl = new AbortController();
  running.set(job.id, ctrl);
  const finish = new AbortController();
  if (job.method === 'record') finishing.set(job.id, finish);
  const store = kept.get(job.id) ?? new PieceStore();
  kept.delete(job.id);
  const spool = spoolOf(job.id);
  let output: Awaited<ReturnType<Spool['output']>> | undefined;
  const hosts = new Set<string>([new URL(job.url).hostname]);
  let lastAt = 0;
  // Bytes as they arrive, not per finished piece: a `files` piece is 8 MB, and on a slow line
  // a count that only moves per piece reads as a download that never started.
  const base = store.bytes;
  let fetched = 0;
  let lastBytes = base;
  let speed = 0;
  let segments: NonNullable<Job['segments']> | undefined;
  const total =
    job.stream.format === 'files'
      ? Object.values(job.stream.sizes ?? {}).reduce((a, n) => a + n, 0)
      : 0;
  const flush = (force = false) => {
    const now = Date.now();
    if (!force && now - lastAt < 500) return;
    const done = base + fetched;
    const dt = (now - lastAt) / 1000;
    if (lastAt && dt > 0)
      speed = Math.round(0.7 * speed + 0.3 * Math.max(0, (done - lastBytes) / dt));
    lastAt = now;
    lastBytes = done;
    void patchJob(job.id, {
      bytes: total ? { done: Math.min(done, total), total } : { done },
      speed: segments?.phase === 'muxing' ? 0 : speed,
      ...(segments ? { segments } : {}),
    });
  };

  const cover = async (url: string) => {
    const host = new URL(url).hostname;
    if (!hosts.has(host)) {
      hosts.add(host);
      // Wait until the header rule covers the new host (a CDN for segments, a key server).
      await send({ engine: 'hosts', jobId: job.id, hosts: [...hosts] });
    }
  };
  // Plan 081: YouTube's stream protocol fills both pieces at once, the first time either is read.
  let sabr: Promise<SabrFiles> | undefined;
  const sabrPiece = async (piece: Piece, signal: AbortSignal): Promise<Blob> => {
    const inputs = job.stream?.sabr;
    if (!inputs) throw new Error(`no SABR inputs for ${piece.url}`);
    sabr ??= fetchSabr(inputs, {
      spool,
      signal,
      onBytes: (n) => {
        fetched += n;
        flush();
      },
      onNote: (detail) =>
        void browser.runtime
          .sendMessage({
            vgDiag: { area: 'job', level: 'warn', type: 'step', jobId: job.id, detail },
          })
          .catch(() => {}),
      refresh: async () => {
        const r = (await browser.runtime
          .sendMessage({ sabrRefresh: job.id })
          .catch(() => undefined)) as { sabr?: SabrInputs; error?: string } | undefined;
        if (!r?.sabr) return undefined;
        // The itags stay this job's own; only the stream inputs are renewed.
        const { videoItag: _v, audioItag: _a, audioTrackId: _t, audioDrc: _d, ...fresh } = r.sabr;
        return fresh;
      },
      fetchFor: async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        await cover(url);
        return fetch(input, init);
      },
    });
    const files = await sabr;
    const file = piece.url === 'sabr:video' ? files.video : files.audio;
    if (!file) throw new Error(`YouTube SABR sent no ${piece.url.slice(5)}`);
    return file;
  };

  const load = async (piece: Piece, signal: AbortSignal): Promise<Blob> => {
    if (piece.url.startsWith('sabr:')) return sabrPiece(piece, signal);
    await cover(piece.url);
    const o: Parameters<typeof fetchBytes>[1] = {
      signal,
      perHost: opts.perHost,
      retries: opts.retries,
      onBytes: (n) => {
        fetched += n;
        flush();
      },
    };
    if (piece.range)
      o.range = { start: piece.range.offset, end: piece.range.offset + piece.range.length - 1 };
    return fetchBytes(piece.url, o);
  };

  try {
    // Plan 060: subtitles only — the chosen tracks as files of their own, no picture or sound.
    if (job.stream.subtitlesOnly) {
      const r = await fetchSubtitles(job.stream, store, { load, signal: ctrl.signal });
      running.delete(job.id);
      const [first, ...rest] = r.subtitles;
      if (!first)
        throw new Error(
          `subtitles not available (${(r.skippedSubtitles ?? []).join(', ')}): the site sent them empty`,
        );
      const blob = (t: string) => new Blob([t], { type: SUBTITLE_TYPE });
      const size = r.subtitles.reduce((a, x) => a + blob(x.text).size, 0);
      await patchJob(job.id, { bytes: { done: size, total: size }, speed: 0 });
      if (r.skippedSubtitles?.length)
        await patchJob(job.id, {
          note: `subtitles not available (${r.skippedSubtitles.join(', ')}): the site sent them empty`,
        });
      await send({
        engine: 'assembled',
        jobId: job.id,
        url: URL.createObjectURL(blob(first.text)),
        ext: `${first.lang ?? 'sub1'}.${first.ext}`,
        extras: rest.map((x, i) => ({
          url: URL.createObjectURL(blob(x.text)),
          suffix: `${x.lang ?? `sub${i + 2}`}.${x.ext}`,
        })),
      });
      return;
    }
    const result = await downloadSegmented(job.stream, job.url, {
      load,
      store,
      concurrency: opts.connections,
      signal: ctrl.signal,
      // SABR pieces are spool files already.
      persist: (piece, blob) =>
        piece.url.startsWith('sabr:') ? Promise.resolve(blob as File) : spool.persist(blob),
      ...(job.method === 'record'
        ? { live: { from: job.liveFrom ?? 'now', finish: finish.signal } }
        : {}),
      target: async (ext) => {
        output = await spool.output(`out.${ext}`);
        return streamTarget(output.stream as unknown as WritableStream);
      },
      ...(job.duration ? { duration: job.duration } : {}),
      onProgress: (p) => {
        segments = { phase: p.phase, done: Math.round(p.done), total: Math.round(p.total) };
        flush(p.done >= p.total);
      },
    });
    running.delete(job.id);
    if (!output) throw new Error('muxer wrote no output');
    const file = await output.file();
    await patchJob(job.id, {
      bytes: { done: file.size, total: file.size },
      speed: 0,
      ...(segments ? { segments } : {}),
      duration: Math.round(result.duration * 1000) / 1000,
    });
    const notes = [
      job.note,
      result.note,
      result.skippedSubtitles?.length
        ? `subtitles not available (${result.skippedSubtitles.join(', ')}): the site sent them empty`
        : undefined,
    ].filter(Boolean);
    if (notes.length > (job.note ? 1 : 0)) await patchJob(job.id, { note: notes.join('; ') });
    const extras = result.subtitles.map((s, i) => ({
      url: URL.createObjectURL(new Blob([s.text], { type: SUBTITLE_TYPE })),
      suffix: `${s.lang ?? `sub${i + 1}`}.${s.ext}`,
    }));
    await send({
      engine: 'assembled',
      jobId: job.id,
      url: URL.createObjectURL(file),
      ext: result.ext,
      ...(result.height ? { height: result.height } : {}),
      extras,
    });
  } catch (e) {
    running.delete(job.id);
    if (ctrl.signal.aborted) {
      if (ctrl.signal.reason === 'pause') kept.set(job.id, store);
      else await clearSpool(job.id);
      return;
    }
    await clearSpool(job.id);
    await send({ engine: 'failed', jobId: job.id, error: String((e as Error).message ?? e) });
  }
}

export function stopSegmented(jobId: string, reason: 'pause' | 'cancel' | 'finish'): void {
  if (reason === 'finish') {
    finishing.get(jobId)?.abort();
    return;
  }
  const ctrl = running.get(jobId);
  ctrl?.abort(reason);
  if (reason === 'cancel') {
    kept.delete(jobId);
    // A running job clears its own spool when it unwinds; a paused one has nobody to do it.
    if (!ctrl) void clearSpool(jobId);
  }
}

export function runningSegmented(): string[] {
  return [...running.keys()];
}
