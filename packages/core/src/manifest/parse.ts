/// <reference path="./vendor.d.ts" />
// One interface over HLS (m3u8-parser), DASH (mpd-parser) and Smooth (own, small): a manifest in,
// renditions + tracks + duration/live/DRM out (plan 006). Engines read segments from here too.
import { Parser } from 'm3u8-parser';
import { parse as parseMpd } from 'mpd-parser';
import { type Rendition, stableId, type Track } from '../detect/model.ts';

export type DrmSystem = 'widevine' | 'playready' | 'fairplay' | 'clearkey' | 'cenc';

export interface ByteRange {
  offset: number;
  length: number;
}

export interface HlsSegmentInfo {
  uri: string;
  duration: number;
  byterange?: ByteRange;
  /** AES-128 / SAMPLE-AES key; `iv` as 32 hex chars when the tag carries one. */
  key?: { method: string; uri?: string; iv?: string };
  map?: { uri: string; byterange?: ByteRange };
  /** A discontinuity starts at this segment. */
  discontinuity: boolean;
}

export interface ParsedManifest {
  format: 'hls' | 'dash' | 'smooth';
  /** HLS master vs media playlist; DASH and Smooth describe the whole presentation. */
  type: 'master' | 'media' | 'presentation';
  /** seconds; undefined for an HLS master until a variant is read (withDuration). */
  duration?: number;
  live: boolean;
  /** Protection systems found; DRM when any is not clearkey (learnings/003). */
  drmSystems: DrmSystem[];
  drm: boolean;
  /** Best first: height, then bandwidth. */
  renditions: Rendition[];
  audio: Track[];
  subtitles: Track[];
  /** HLS media playlists only. */
  segments?: HlsSegmentInfo[];
  targetDuration?: number;
  mediaSequence?: number;
}

const resolve = (ref: string, base: string) => {
  try {
    return new URL(ref, base).href;
  } catch {
    return ref;
  }
};

const VIDEO_CODEC = /^(avc|hvc|hev|vp0?[89]|av01|dvh|dva)/i;
const videoCodecs = (codecs?: string) =>
  codecs
    ?.split(',')
    .map((c) => c.trim())
    .filter((c) => VIDEO_CODEC.test(c))
    .join(',') || undefined;

function byBest(a: Rendition, b: Rendition): number {
  return (b.height ?? 0) - (a.height ?? 0) || (b.bandwidth ?? 0) - (a.bandwidth ?? 0);
}

function drmFrom(systems: DrmSystem[]): { drmSystems: DrmSystem[]; drm: boolean } {
  const unique = [...new Set(systems)];
  return { drmSystems: unique, drm: unique.some((s) => s !== 'clearkey') };
}

const SYSTEM_IDS: [RegExp, DrmSystem][] = [
  [/edef8ba9-79d6-4ace-a3c8-27dcd51d21ed|com\.widevine/i, 'widevine'],
  [/9a04f079-9840-4286-ab92-e65be0885f95|com\.microsoft\.playready/i, 'playready'],
  [
    /94ce86fb-07ff-4f43-adb8-93d2fa968ca2|com\.apple\.(fps|streamingkeydelivery)|^skd:/i,
    'fairplay',
  ],
  [
    /e2719d58-a985-b3c9-781a-b030af78d30e|1077efec-c0b2-4d02-ace3-3c1e52e2fb4b|org\.w3\.clearkey/i,
    'clearkey',
  ],
];

const systemOf = (s: string): DrmSystem | undefined => SYSTEM_IDS.find(([re]) => re.test(s))?.[1];

/** HLS keys that mean DRM: any KEYFORMAT/URI naming a DRM system (identity keys are clear). */
function hlsDrm(text: string): DrmSystem[] {
  const out: DrmSystem[] = [];
  for (const m of text.matchAll(/^#EXT-X-(?:SESSION-)?KEY:(.*)$/gm)) {
    const attrs = m[1] ?? '';
    if (/METHOD=NONE/.test(attrs)) continue;
    const format = /KEYFORMAT="([^"]+)"/.exec(attrs)?.[1] ?? 'identity';
    const uri = /URI="([^"]+)"/.exec(attrs)?.[1] ?? '';
    const system = systemOf(format) ?? systemOf(uri);
    if (system) out.push(system);
  }
  return out;
}

function hex(iv: Uint32Array | Record<string, number> | undefined): string | undefined {
  if (!iv) return undefined;
  return Array.from({ length: 4 }, (_, i) => ((iv as Record<number, number>)[i] ?? 0) >>> 0)
    .map((w) => w.toString(16).padStart(8, '0'))
    .join('');
}

function parseHls(text: string, url: string): ParsedManifest {
  const parser = new Parser();
  parser.push(text);
  parser.end();
  const m = parser.manifest;
  const drm = drmFrom(hlsDrm(text));

  if (m.playlists?.length) {
    // The same variant is often listed once per audio group: one rendition per URI.
    const byUri = [...new Map(m.playlists.map((p) => [resolve(p.uri, url), p])).values()];
    // Plan 069/071: an audio-only variant (CODECS names no video, no RESOLUTION) is not a picture
    // quality — listed as one it showed as a second "Video" choice on one-quality streams. Kept
    // only when every variant is audio (an audio stream).
    const audioOnly = (p: (typeof byUri)[number]) => {
      const codecs = p.attributes.CODECS as string | undefined;
      return !!codecs && !videoCodecs(codecs) && !p.attributes.RESOLUTION;
    };
    const unique = byUri.every(audioOnly) ? byUri : byUri.filter((p) => !audioOnly(p));
    const built = unique
      .map((p): Rendition => {
        const a = p.attributes;
        const res = a.RESOLUTION as { width: number; height: number } | undefined;
        const uri = resolve(p.uri, url);
        const r: Rendition = { id: stableId('r', uri), uri };
        if (res) Object.assign(r, { width: res.width, height: res.height });
        if (typeof a['FRAME-RATE'] === 'number') r.fps = a['FRAME-RATE'];
        const codecs = videoCodecs(a.CODECS as string | undefined);
        if (codecs) r.codecs = codecs;
        const bw = Number(a['AVERAGE-BANDWIDTH'] ?? a.BANDWIDTH);
        if (bw) r.bandwidth = bw;
        if (/^(PQ|HLG)$/.test(String(a['VIDEO-RANGE'] ?? ''))) r.hdr = true;
        if (typeof a.AUDIO === 'string') r.audioGroup = a.AUDIO;
        return r;
      })
      .sort(byBest);
    // Redundant streams (RFC 8216 §6.2.3): the same variant at a second address for failover.
    // One choice, the other addresses kept as backups.
    const renditions: Rendition[] = [];
    const bySame = new Map<string, Rendition>();
    for (const r of built) {
      const key = JSON.stringify([
        r.width,
        r.height,
        r.bandwidth,
        r.codecs,
        r.fps,
        r.hdr,
        r.audioGroup,
      ]);
      const first = bySame.get(key);
      if (first && r.uri) {
        first.backups = [...(first.backups ?? []), r.uri];
        continue;
      }
      bySame.set(key, r);
      renditions.push(r);
    }
    const groupTracks = (type: 'AUDIO' | 'SUBTITLES'): Track[] => {
      const seen = new Set<string>();
      const out: Track[] = [];
      for (const [group, entries] of Object.entries(m.mediaGroups?.[type] ?? {})) {
        for (const [name, e] of Object.entries(entries)) {
          const dedupe = `${e.language ?? ''}|${name}`;
          if (seen.has(dedupe)) continue;
          seen.add(dedupe);
          const uri = e.uri ? resolve(e.uri, url) : undefined;
          const t: Track = {
            id: stableId('t', `${type}|${group}|${name}`),
            type: type === 'AUDIO' ? 'audio' : 'subtitle',
            name,
            group,
          };
          if (uri) t.uri = uri;
          if (e.language) t.lang = e.language;
          if (e.default) t.isDefault = true;
          out.push(t);
        }
      }
      return out;
    };
    return {
      format: 'hls',
      type: 'master',
      live: false,
      ...drm,
      renditions,
      audio: groupTracks('AUDIO'),
      subtitles: groupTracks('SUBTITLES'),
    };
  }

  const starts = new Set(m.discontinuityStarts);
  const segments = m.segments.map((s, i): HlsSegmentInfo => {
    const seg: HlsSegmentInfo = {
      uri: resolve(s.uri, url),
      duration: s.duration,
      discontinuity: starts.has(i),
    };
    if (s.byterange) seg.byterange = { ...s.byterange };
    if (s.key) {
      const key: NonNullable<HlsSegmentInfo['key']> = { method: s.key.method };
      if (s.key.uri) key.uri = s.key.uri.startsWith('skd:') ? s.key.uri : resolve(s.key.uri, url);
      const iv = hex(s.key.iv);
      if (iv) key.iv = iv;
      seg.key = key;
    }
    if (s.map) {
      seg.map = { uri: resolve(s.map.uri, url) };
      if (s.map.byterange) seg.map.byterange = { ...s.map.byterange };
    }
    return seg;
  });
  const live = !m.endList && m.playlistType !== 'VOD';
  const out: ParsedManifest = {
    format: 'hls',
    type: 'media',
    live,
    ...drm,
    renditions: [],
    audio: [],
    subtitles: [],
    segments,
  };
  if (!live) out.duration = segments.reduce((t, s) => t + s.duration, 0);
  if (m.targetDuration !== undefined) out.targetDuration = m.targetDuration;
  if (m.mediaSequence !== undefined) out.mediaSequence = m.mediaSequence;
  return out;
}

function parseDash(text: string, url: string): ParsedManifest {
  const m = parseMpd(text, { manifestUri: url });
  const systems: DrmSystem[] = [];
  const collect = (cp: Record<string, { attributes?: Record<string, string> }> | undefined) => {
    for (const [k, v] of Object.entries(cp ?? {})) {
      const s = systemOf(k) ?? systemOf(v.attributes?.schemeIdUri ?? '');
      if (s) systems.push(s);
      else if (k === 'mp4protection') systems.push('cenc');
    }
  };
  for (const p of m.playlists) collect(p.contentProtection);
  for (const group of Object.values(m.mediaGroups.AUDIO ?? {}))
    for (const e of Object.values(group)) for (const p of e.playlists) collect(p.contentProtection);
  // `cenc` alone (no system named) still means encrypted samples.
  const found = systems.some((s) => s !== 'cenc') ? systems.filter((s) => s !== 'cenc') : systems;

  const live = m.endList === false || m.minimumUpdatePeriod !== undefined;
  const audio: Track[] = [];
  for (const [group, entries] of Object.entries(m.mediaGroups.AUDIO ?? {})) {
    for (const [name, e] of Object.entries(entries)) {
      const p = e.playlists[0];
      const t: Track = { id: stableId('t', `AUDIO|${group}|${name}`), type: 'audio', name, group };
      if (e.language) t.lang = e.language;
      if (e.default) t.isDefault = true;
      if (p?.attributes.NAME) t.uri = p.attributes.NAME;
      if (p?.attributes.CODECS) t.codecs = p.attributes.CODECS;
      if (p?.attributes.BANDWIDTH) t.bandwidth = p.attributes.BANDWIDTH;
      audio.push(t);
    }
  }
  const subtitles: Track[] = [];
  for (const [group, entries] of Object.entries(m.mediaGroups.SUBTITLES ?? {})) {
    for (const [name, e] of Object.entries(entries)) {
      const t: Track = {
        id: stableId('t', `SUBTITLES|${group}|${name}`),
        type: 'subtitle',
        name,
        group,
      };
      if (e.language) t.lang = e.language;
      if (e.uri) t.uri = e.uri;
      subtitles.push(t);
    }
  }
  const renditions = m.playlists
    .map((p): Rendition => {
      const a = p.attributes;
      const r: Rendition = { id: stableId('r', `${url}#${a.NAME ?? p.uri}`) };
      if (a.NAME) r.uri = a.NAME;
      if (a.RESOLUTION)
        Object.assign(r, { width: a.RESOLUTION.width, height: a.RESOLUTION.height });
      if (a['FRAME-RATE']) r.fps = a['FRAME-RATE'];
      if (a.CODECS) r.codecs = a.CODECS;
      if (a.BANDWIDTH) r.bandwidth = a.BANDWIDTH;
      return r;
    })
    .sort(byBest);
  const out: ParsedManifest = {
    format: 'dash',
    type: 'presentation',
    live,
    ...drmFrom(found),
    renditions,
    audio,
    subtitles,
  };
  if (!live && m.duration) out.duration = m.duration;
  return estimate(out);
}

function parseSmooth(text: string, url: string): ParsedManifest {
  const attr = (s: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(s)?.[1];
  const root = /<SmoothStreamingMedia[^>]*>/.exec(text)?.[0] ?? '';
  const timescale = Number(attr(root, 'TimeScale') ?? 10_000_000);
  const live = attr(root, 'IsLive')?.toUpperCase() === 'TRUE';
  const renditions: Rendition[] = [];
  const audio: Track[] = [];
  const subtitles: Track[] = [];
  for (const m of text.matchAll(/<StreamIndex([^>]*)>([\s\S]*?)<\/StreamIndex>/g)) {
    const head = m[1] ?? '';
    const body = m[2] ?? '';
    const type = attr(head, 'Type');
    const name = attr(head, 'Name') ?? type ?? 'stream';
    const lang = attr(head, 'Language');
    for (const q of body.matchAll(/<QualityLevel([^>]*?)\/?>/g)) {
      const a = q[1] ?? '';
      const bitrate = Number(attr(a, 'Bitrate'));
      if (type === 'video') {
        const r: Rendition = { id: stableId('r', `${url}#video#${bitrate}`), uri: String(bitrate) };
        const w = Number(attr(a, 'MaxWidth'));
        const h = Number(attr(a, 'MaxHeight'));
        if (w && h) Object.assign(r, { width: w, height: h });
        const fourcc = attr(a, 'FourCC');
        if (fourcc) r.codecs = fourcc.toLowerCase();
        if (bitrate) r.bandwidth = bitrate;
        renditions.push(r);
      } else if (type === 'audio') {
        // `uri` = the StreamIndex name: what a download selects the stream by (plan 026).
        const t: Track = {
          id: stableId('t', `${url}#audio#${name}#${bitrate}`),
          type: 'audio',
          name,
          uri: name,
        };
        if (lang) t.lang = lang;
        if (bitrate) t.bandwidth = bitrate;
        audio.push(t);
        break; // one track per StreamIndex; its quality levels are bitrate variants
      } else if (type === 'text') {
        const t: Track = { id: stableId('t', `${url}#text#${name}`), type: 'subtitle', name };
        if (lang) t.lang = lang;
        subtitles.push(t);
        break;
      }
    }
  }
  const out: ParsedManifest = {
    format: 'smooth',
    type: 'presentation',
    live,
    ...drmFrom(/<Protection\b/.test(text) ? ['playready'] : []),
    renditions: renditions.sort(byBest),
    audio,
    subtitles,
  };
  const duration = Number(attr(root, 'Duration'));
  if (!live && duration) out.duration = duration / timescale;
  return estimate(out);
}

/** Estimated sizes once duration is known: (video + default audio bandwidth) × duration / 8. */
function estimate(p: ParsedManifest): ParsedManifest {
  if (!p.duration) return p;
  const audio = p.audio.find((t) => t.isDefault)?.bandwidth ?? p.audio[0]?.bandwidth ?? 0;
  for (const r of p.renditions)
    if (r.bandwidth)
      r.estimatedSize = Math.round(
        ((r.bandwidth + (p.format === 'hls' ? 0 : audio)) * p.duration) / 8,
      );
  return p;
}

/** Fills duration (and size estimates) into an HLS master from one of its media playlists. */
export function withDuration(master: ParsedManifest, media: ParsedManifest): ParsedManifest {
  const out: ParsedManifest = { ...master, live: media.live };
  if (media.duration !== undefined) out.duration = media.duration;
  out.drmSystems = [...new Set([...master.drmSystems, ...media.drmSystems])];
  out.drm = master.drm || media.drm;
  return estimate(out);
}

export function parseManifest(
  format: 'hls' | 'dash' | 'smooth',
  text: string,
  url: string,
): ParsedManifest {
  if (format === 'hls') return parseHls(text, url);
  if (format === 'dash') return parseDash(text, url);
  return parseSmooth(text, url);
}
