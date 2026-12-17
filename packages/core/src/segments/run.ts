// A segmented download end to end (plan 008): plan the tracks, fetch every piece with N workers
// (the caller's `load` owns retries, headers and per-host limits), then remux from what was
// fetched. Fetched pieces live in a PieceStore the caller may keep across a pause.
import {
  ALL_FORMATS,
  BlobSource,
  BufferSource,
  CustomPathedSource,
  CustomSource,
  Input,
  type Source,
} from 'mediabunny';
import { parseManifest } from '../manifest/parse.ts';
import { captureLive, type LiveOptions } from './live.ts';
import {
  type Piece,
  type PlannedTrack,
  planDash,
  planFiles,
  planHls,
  planSmooth,
  type StreamSelection,
} from './plan.ts';
import {
  type PacketLane,
  type RemuxInput,
  type RemuxResult,
  remux,
  type TargetFactory,
} from './remux.ts';
import { decryptSampleAesTs, hlsIv } from './sampleaes.ts';
import { fragmentPackets, smoothConfig } from './smooth.ts';
import { PieceStore, pieceKey } from './store.ts';
import { mergeVtt, srtToVtt, subtitleExt, vttToSrt, xmlToVtt } from './subtitles.ts';
import { startsClean, unwrapSegment } from './unwrap.ts';

export interface SegmentProgress {
  phase: 'fetching' | 'muxing';
  /** pieces (fetching) or seconds (muxing) */
  done: number;
  total: number;
  bytes: number;
}

export interface SegmentedOptions {
  /** Fetches one piece (a whole file or a byte range); retries are the loader's job. */
  load: (piece: Piece, signal: AbortSignal) => Promise<Blob>;
  concurrency: number;
  signal: AbortSignal;
  store?: PieceStore;
  onProgress?: (p: SegmentProgress) => void;
  /** Duration hint for muxing progress. */
  duration?: number;
  /** Moves a fetched piece out of memory (e.g. to a file) and returns the Blob to keep. */
  persist?: (piece: Piece, blob: Blob) => Promise<Blob>;
  /** Streams the output somewhere (a file); without it the result is in memory (`data`). */
  target?: TargetFactory;
  /** Record a live HLS stream (plan 009) instead of downloading a VOD. */
  live?: LiveOptions;
}

export interface SegmentedResult extends RemuxResult {
  subtitles: { text: string; ext: string; lang?: string; name?: string }[];
  /** Subtitle tracks that came back empty (not saved). */
  skippedSubtitles?: string[];
}

const text = async (b: Blob) => b.text();

/** Fetches a whole small file through the store (playlists, keys). */
async function small(store: PieceStore, url: string, o: SegmentedOptions): Promise<Blob> {
  const p = { url };
  const got = store.get(p);
  if (got) return got;
  const blob = await o.load(p, o.signal);
  store.put(p, blob);
  return blob;
}

interface HlsTrack {
  track: PlannedTrack;
  pieces: Piece[];
  /** Pieces that are ciphertext: never unwrapped. */
  encrypted: Set<string>;
  /** SAMPLE-AES segments we decrypt ourselves (the demuxer can't), with their key and IV. */
  sampleAes: { piece: Piece; key: string; iv: Uint8Array }[];
  /** The playlist with SAMPLE-AES keys neutralised, for the demuxer to read the clear segments. */
  playlist?: string;
}

/** Reads each HLS media playlist and lists its pieces: init maps, keys, segments. */
async function hlsPieces(
  tracks: PlannedTrack[],
  store: PieceStore,
  o: SegmentedOptions,
): Promise<HlsTrack[]> {
  const out: HlsTrack[] = [];
  for (const track of tracks) {
    if (track.source.via !== 'hls') continue;
    const url = track.source.url;
    const parsed = parseManifest('hls', await text(await small(store, url, o)), url);
    if (parsed.type === 'master')
      throw new Error('expected a media playlist, got a master playlist');
    if (parsed.live) throw new Error('live stream: use recording (plan 009)');
    if (parsed.drm) throw new Error('Protected (DRM): not downloadable');
    const pieces: Piece[] = [];
    const encrypted = new Set<string>();
    const sampleAes: HlsTrack['sampleAes'] = [];
    const seen = new Set<string>();
    const add = (p: Piece, enc = false) => {
      const k = pieceKey(p);
      if (enc) encrypted.add(k);
      if (seen.has(k)) return;
      seen.add(k);
      pieces.push(p);
    };
    (parsed.segments ?? []).forEach((s, i) => {
      const enc = !!s.key && s.key.method !== 'NONE';
      if (enc && s.key?.uri) add({ url: s.key.uri });
      if (s.map)
        add(s.map.byterange ? { url: s.map.uri, range: s.map.byterange } : { url: s.map.uri }, enc);
      const piece: Piece = s.byterange ? { url: s.uri, range: s.byterange } : { url: s.uri };
      add(piece, enc);
      if (s.key?.method === 'SAMPLE-AES') {
        if (s.map) throw new Error('SAMPLE-AES over fMP4 segments is not supported yet');
        if (!s.key.uri) throw new Error('SAMPLE-AES key has no URI');
        sampleAes.push({
          piece,
          key: s.key.uri,
          iv: hlsIv(s.key.iv, (parsed.mediaSequence ?? 0) + i),
        });
      }
    });
    const h: HlsTrack = { track, pieces, encrypted, sampleAes };
    if (sampleAes.length)
      h.playlist = (await text(await small(store, url, o))).replace(
        /^#EXT-X-KEY:METHOD=SAMPLE-AES\b.*$/gm,
        '#EXT-X-KEY:METHOD=NONE',
      );
    out.push(h);
  }
  return out;
}

/** Fetches pieces with `concurrency` workers in list order; already-stored ones are skipped. */
async function fetchAll(
  pieces: Piece[],
  encrypted: Set<string>,
  store: PieceStore,
  o: SegmentedOptions,
): Promise<void> {
  const total = pieces.length;
  let done = pieces.filter((p) => store.has(p)).length;
  const queue = pieces.filter((p) => !store.has(p));
  const report = () => o.onProgress?.({ phase: 'fetching', done, total, bytes: store.bytes });
  report();
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      if (o.signal.aborted) throw o.signal.reason;
      let blob = await o.load(p, o.signal);
      // Disguised segments (D7): look at the first KiB; read the whole piece only to strip one.
      if (!encrypted.has(pieceKey(p)) && !p.range) {
        const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
        if (!startsClean(head)) {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const clean = unwrapSegment(bytes);
          if (clean !== bytes) blob = new Blob([clean as BlobPart]);
        }
      }
      store.put(p, o.persist ? await o.persist(p, blob) : blob);
      done++;
      report();
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(o.concurrency, queue.length)) }, worker),
  );
}

/** A Mediabunny source serving every file the HLS reader asks for from the store. */
function hlsSource(root: string, store: PieceStore, o: SegmentedOptions): CustomPathedSource {
  return new CustomPathedSource(root, async (req): Promise<Source> => {
    const url = new URL(req.path, root).href;
    const whole = store.sparseBlob(url);
    if (whole) return new BlobSource(whole);
    const size = store.sizeOf(url);
    if (size !== undefined)
      return new CustomSource({
        prefetchProfile: 'network',
        getSize: () => size,
        read: async (start, end) => {
          const got = await store.read(url, start, end);
          if (got) return got;
          const blob = await o.load(
            { url, range: { offset: start, length: end - start } },
            o.signal,
          );
          return new Uint8Array(await blob.arrayBuffer());
        },
      });
    // Something the playlist scan didn't list (a nested playlist, an unlisted key).
    return new BufferSource(await (await small(store, url, o)).arrayBuffer());
  });
}

/** A Smooth stream's packets, fragment by fragment from the store, timed from the Manifest. */
async function* smoothPackets(
  src: Extract<PlannedTrack['source'], { via: 'smooth' }>,
  store: PieceStore,
): AsyncGenerator<import('mediabunny').EncodedPacket> {
  for (const [i, piece] of src.pieces.entries()) {
    const chunk = src.stream.chunks[i];
    const blob = store.get(piece);
    if (!chunk || !blob) throw new Error(`Smooth: fragment ${i} missing`);
    yield* fragmentPackets(new Uint8Array(await blob.arrayBuffer()), chunk.t, src.stream.timescale);
  }
}

/**
 * The chosen subtitle tracks as files (plans 008, 060): a file, or an HLS playlist of WebVTT
 * segments merged into one; converted when a format is asked for; empty answers skipped.
 */
export async function fetchSubtitles(
  sel: StreamSelection,
  store: PieceStore,
  o: Pick<SegmentedOptions, 'load' | 'signal'>,
): Promise<Pick<SegmentedResult, 'subtitles' | 'skippedSubtitles'>> {
  const subtitles: SegmentedResult['subtitles'] = [];
  const skipped: string[] = [];
  const opts = o as SegmentedOptions;
  for (const s of sel.subtitles ?? []) {
    const body = await text(await small(store, s.url, opts));
    let out = body;
    if (body.trimStart().startsWith('#EXTM3U')) {
      const parsed = parseManifest('hls', body, s.url);
      const parts: string[] = [];
      for (const seg of parsed.segments ?? [])
        parts.push(await text(await small(store, seg.uri, opts)));
      out = mergeVtt(parts);
    }
    // An empty answer (YouTube without its token, an expired URL) is not a subtitle file.
    if (!out.trim() || !/-->|<(p|text)\b|^\d+\s*$/m.test(out)) {
      skipped.push(s.lang ?? s.name ?? s.url);
      continue;
    }
    let ext = subtitleExt(out);
    // XML captions (YouTube's own format, TTML) are saved as WebVTT: no player opens the XML.
    if (ext === 'ttml') {
      const vtt = xmlToVtt(out);
      if (vtt) {
        out = vtt;
        ext = 'vtt';
      }
    }
    if (sel.subtitleFormat === 'srt' && ext === 'vtt') {
      out = vttToSrt(out);
      ext = 'srt';
    } else if (sel.subtitleFormat === 'vtt' && ext === 'srt') {
      out = srtToVtt(out);
      ext = 'vtt';
    }
    const sub: SegmentedResult['subtitles'][number] = { text: out, ext };
    if (s.lang) sub.lang = s.lang;
    if (s.name) sub.name = s.name;
    subtitles.push(sub);
  }
  return { subtitles, ...(skipped.length ? { skippedSubtitles: skipped } : {}) };
}

export async function downloadSegmented(
  sel: StreamSelection,
  sourceUrl: string,
  o: SegmentedOptions,
): Promise<SegmentedResult> {
  const store = o.store ?? new PieceStore();
  let tracks: PlannedTrack[];
  if (sel.format === 'files') tracks = planFiles(sel);
  else if (sel.format === 'hls') tracks = planHls(sel, sourceUrl);
  else if (sel.format === 'dash')
    tracks = planDash(sel, await text(await small(store, sourceUrl, o)), sourceUrl);
  else tracks = planSmooth(sel, await text(await small(store, sourceUrl, o)), sourceUrl);

  // 0. Live: follow every playlist until it ends or the user stops; each then reads as VOD.
  if (o.live) {
    if (sel.format !== 'hls') throw new Error('live recording supports HLS (DASH live: not yet)');
    const counts = new Map<string, [number, number]>();
    await Promise.all(
      tracks.map((t) =>
        t.source.via === 'hls'
          ? captureLive(t.source.url, store, {
              load: o.load,
              ...(o.persist ? { persist: o.persist } : {}),
              signal: o.signal,
              live: o.live as LiveOptions,
              onSegment: (n, secs) => {
                counts.set(t.source.via === 'hls' ? t.source.url : '', [n, secs]);
                const all = [...counts.values()];
                o.onProgress?.({
                  phase: 'fetching',
                  done: all.reduce((a, [x]) => a + x, 0),
                  total: 0,
                  bytes: store.bytes,
                });
              },
            })
          : Promise.resolve(),
      ),
    );
  }

  // 1. Fetch.
  const hls = await hlsPieces(tracks, store, o);
  const all: Piece[] = [];
  const encrypted = new Set<string>();
  for (const h of hls) {
    all.push(...h.pieces);
    for (const k of h.encrypted) encrypted.add(k);
  }
  for (const t of tracks)
    if (t.source.via === 'pieces' || t.source.via === 'smooth') all.push(...t.source.pieces);
  await fetchAll(all, encrypted, store, o);
  // SAMPLE-AES (identity key): decrypt the samples, then let the demuxer read clear TS.
  for (const h of hls) {
    if (!h.sampleAes.length || h.track.source.via !== 'hls') continue;
    const keys = new Map<string, Uint8Array>();
    for (const { piece, key, iv } of h.sampleAes) {
      if (o.signal.aborted) throw o.signal.reason;
      let k = keys.get(key);
      if (!k) {
        k = new Uint8Array(await (await small(store, key, o)).arrayBuffer());
        if (k.length !== 16) throw new Error(`SAMPLE-AES key is ${k.length} bytes, expected 16`);
        keys.set(key, k);
      }
      const seg = new Uint8Array(await (store.get(piece) as Blob).arrayBuffer());
      const clear = new Blob([decryptSampleAesTs(seg, k, iv) as BlobPart]);
      store.replace(piece, o.persist ? await o.persist(piece, clear) : clear);
    }
    store.replace({ url: h.track.source.url }, new Blob([h.playlist ?? '']));
  }

  // 2. Remux.
  const inputs: (RemuxInput | PacketLane)[] = tracks.map((t) => {
    const src = t.source;
    if (src.via === 'smooth') {
      const { type, codec, config } = smoothConfig(src.stream, src.level);
      const lane: PacketLane = { type, codec, config, packets: smoothPackets(src, store) };
      if (t.lang) lane.lang = t.lang;
      if (t.name) lane.name = t.name;
      return lane;
    }
    const source =
      src.via === 'hls'
        ? hlsSource(src.url, store, o)
        : new BlobSource(new Blob(src.pieces.map((p) => store.get(p) as Blob)));
    const r: RemuxInput = { input: new Input({ formats: ALL_FORMATS, source }), take: t.take };
    if (t.lang) r.lang = t.lang;
    if (t.name) r.name = t.name;
    return r;
  });
  const total = o.duration ?? 0;
  try {
    const result = await remux(inputs, {
      signal: o.signal,
      ...(o.target ? { target: o.target } : {}),
      ...(o.duration ? { duration: o.duration } : {}),
      ...(sel.output ? { output: sel.output } : {}),
      onProgress: (s) => o.onProgress?.({ phase: 'muxing', done: s, total, bytes: store.bytes }),
    });

    // 3. Subtitles, as sidecar files.
    const subs = await fetchSubtitles(sel, store, o);
    return { ...result, ...subs };
  } finally {
    for (const i of inputs) if ('input' in i) i.input.dispose();
  }
}
