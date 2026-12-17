// Live HLS recording (plan 009): follow a media playlist at its target-duration cadence, fetch
// every new segment as it appears, stop at ENDLIST or when asked, then describe what was
// captured as a VOD playlist — the regular segmented path remuxes it from there.
import { type HlsSegmentInfo, parseManifest } from '../manifest/parse.ts';
import type { Piece } from './plan.ts';
import { hlsIv } from './sampleaes.ts';
import type { PieceStore } from './store.ts';

export interface LiveOptions {
  /** 'now': start at the live edge (the newest segment). 'start': everything the window still holds. */
  from: 'now' | 'start';
  /** Aborted when the user stops: finish with what was captured. */
  finish: AbortSignal;
}

interface Captured extends HlsSegmentInfo {
  seq: number;
}

const sleep = (ms: number, ...signals: AbortSignal[]) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    for (const s of signals)
      s.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true },
      );
  });

const pieceOf = (s: { uri: string; byterange?: { offset: number; length: number } }): Piece =>
  s.byterange ? { url: s.uri, range: s.byterange } : { url: s.uri };

/** The captured segments as a VOD playlist (explicit IVs, so gaps can't shift them). */
export function vodPlaylist(segs: Captured[], targetDuration: number): string {
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    `#EXT-X-TARGETDURATION:${Math.ceil(targetDuration)}`,
    `#EXT-X-MEDIA-SEQUENCE:${segs[0]?.seq ?? 0}`,
    '#EXT-X-PLAYLIST-TYPE:VOD',
  ];
  let key = '';
  let map = '';
  let prev: number | undefined;
  for (const s of segs) {
    // A discontinuity the playlist declared, or segments we never saw in between.
    if (s.discontinuity || (prev !== undefined && s.seq !== prev + 1))
      lines.push('#EXT-X-DISCONTINUITY');
    prev = s.seq;
    const k =
      s.key && s.key.method !== 'NONE'
        ? `#EXT-X-KEY:METHOD=${s.key.method},URI="${s.key.uri ?? ''}",IV=0x${s.key.iv ?? [...hlsIv(undefined, s.seq)].map((b) => b.toString(16).padStart(2, '0')).join('')}`
        : '#EXT-X-KEY:METHOD=NONE';
    if (k !== key && (key || k !== '#EXT-X-KEY:METHOD=NONE')) lines.push(k);
    key = k;
    if (s.map) {
      const m = `#EXT-X-MAP:URI="${s.map.uri}"${s.map.byterange ? `,BYTERANGE="${s.map.byterange.length}@${s.map.byterange.offset}"` : ''}`;
      if (m !== map) lines.push(m);
      map = m;
    }
    lines.push(`#EXTINF:${s.duration.toFixed(6)},`);
    if (s.byterange) lines.push(`#EXT-X-BYTERANGE:${s.byterange.length}@${s.byterange.offset}`);
    lines.push(s.uri);
  }
  lines.push('#EXT-X-ENDLIST', '');
  return lines.join('\n');
}

/**
 * Follows one live media playlist until ENDLIST or `live.finish`, storing every new segment
 * (and its key/map) as it appears; finally stores a VOD playlist in place of the live one.
 */
export async function captureLive(
  url: string,
  store: PieceStore,
  o: {
    load: (p: Piece, signal: AbortSignal) => Promise<Blob>;
    persist?: (p: Piece, b: Blob) => Promise<Blob>;
    signal: AbortSignal;
    live: LiveOptions;
    onSegment?: (count: number, seconds: number) => void;
  },
): Promise<void> {
  const captured: Captured[] = [];
  const have = new Set<number>();
  let target = 6;
  let first = true;
  let seconds = 0;
  const put = async (p: Piece) => {
    if (store.has(p)) return;
    const blob = await o.load(p, o.signal);
    store.put(p, o.persist ? await o.persist(p, blob) : blob);
  };
  for (;;) {
    if (o.signal.aborted) throw o.signal.reason;
    const parsed = parseManifest('hls', await (await o.load({ url }, o.signal)).text(), url);
    if (parsed.type === 'master')
      throw new Error('expected a media playlist, got a master playlist');
    if (parsed.drm) throw new Error('Protected (DRM): not downloadable');
    target = parsed.targetDuration ?? target;
    const base = parsed.mediaSequence ?? 0;
    let segs = (parsed.segments ?? []).map((s, i): Captured => ({ ...s, seq: base + i }));
    if (first && o.live.from === 'now' && parsed.live) segs = segs.slice(-1);
    first = false;
    for (const s of segs) {
      if (have.has(s.seq) || (captured.length && s.seq < (captured.at(-1)?.seq ?? 0))) continue;
      if (o.live.finish.aborted) break;
      if (s.key?.uri && s.key.method !== 'NONE') await put({ url: s.key.uri });
      if (s.map) await put(pieceOf(s.map));
      await put(pieceOf(s));
      have.add(s.seq);
      captured.push(s);
      seconds += s.duration;
      o.onSegment?.(captured.length, seconds);
    }
    if (!parsed.live || o.live.finish.aborted) break;
    // New segments appear about once per target duration; poll at half of it.
    await sleep(Math.max(500, (target * 1000) / 2), o.signal, o.live.finish);
    if (o.live.finish.aborted) break;
  }
  if (!captured.length) throw new Error('nothing was recorded (no segment arrived)');
  store.replace({ url }, new Blob([vodPlaylist(captured, target)]));
}
