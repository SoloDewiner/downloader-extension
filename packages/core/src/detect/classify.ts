// Decides what one observed network response is: a downloadable file, a manifest, a segment
// of something else, something to sniff, or noise (docs/research/04 D1–D3, D11, D13).
import type { Container } from './model.ts';

export interface ResponseInfo {
  url: string;
  status: number;
  /** Content-Type without parameters, lowercased; undefined when absent. */
  mime?: string;
  /** Total size: Content-Range total for 206, else Content-Length. */
  size?: number;
  /** webRequest ResourceType: 'media', 'xmlhttprequest', 'main_frame', 'image', … */
  requestType: string;
}

export type Classification =
  | { kind: 'file'; container?: Container }
  | { kind: 'manifest'; format: 'hls' | 'dash' | 'smooth' }
  | { kind: 'segment' }
  | { kind: 'sniff' }
  | { kind: 'ignore'; reason: string };

export interface ClassifyOptions {
  /** Progressive files smaller than this are ignored (beeps, pings, thumbnails). */
  minFileBytes: number;
  /** Ambiguous non-media requests are only sniffed when at least this big. */
  minSniffBytes: number;
}

export const DEFAULT_CLASSIFY: ClassifyOptions = {
  minFileBytes: 64 * 1024,
  minSniffBytes: 512 * 1024,
};

const HLS_MIMES = new Set([
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/mpegurl',
  'audio/x-mpegurl',
  'video/x-mpegurl',
]);
const DASH_MIMES = new Set(['application/dash+xml']);
const SEGMENT_MIMES = new Set(['video/mp2t', 'video/iso.segment', 'audio/iso.segment']);
const SEGMENT_EXTS = new Set(['ts', 'm4s', 'cmfv', 'cmfa', 'cmft', 'm4f']);

const FILE_EXTS: Record<string, Container> = {
  mp4: 'mp4',
  m4v: 'mp4',
  m4a: 'm4a',
  mov: 'mov',
  webm: 'webm',
  mkv: 'mkv',
  flv: 'flv',
  mp3: 'mp3',
  ogg: 'ogg',
  oga: 'ogg',
  ogv: 'ogg',
  opus: 'ogg',
  wav: 'wav',
  aac: 'aac',
};

const MIME_CONTAINERS: Record<string, Container> = {
  'video/mp4': 'mp4',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'audio/webm': 'webm',
  'video/x-matroska': 'mkv',
  'video/x-flv': 'flv',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/ogg': 'ogg',
  'video/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/aac': 'aac',
};

/** Lowercased last path extension, without the dot. */
export function extensionOf(url: string): string {
  try {
    const path = new URL(url).pathname;
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  } catch {
    return '';
  }
}

/** Media types a file name may carry that `FILE_EXTS` leaves out (they are not detected as such). */
const SAVE_ONLY_EXTS = new Set(['ts', 'm2ts', 'avi', '3gp', 'flac']);

/**
 * The media type the address names, or undefined (plan 127): `/play.php` and `/get.aspx` are
 * pages, and used to be saved under that extension.
 */
export function mediaExtensionOf(url: string): string | undefined {
  const e = extensionOf(url);
  return e && (FILE_EXTS[e] !== undefined || SAVE_ONLY_EXTS.has(e)) ? e : undefined;
}

const IGNORED_TYPES = new Set([
  'main_frame',
  'sub_frame',
  'stylesheet',
  'script',
  'font',
  'csp_report',
  'ping',
  'websocket',
]);

export function classify(
  r: ResponseInfo,
  opts: ClassifyOptions = DEFAULT_CLASSIFY,
): Classification {
  if (r.status !== 200 && r.status !== 206) return { kind: 'ignore', reason: `status ${r.status}` };
  if (IGNORED_TYPES.has(r.requestType)) return { kind: 'ignore', reason: r.requestType };
  const mime = r.mime ?? '';
  const ext = extensionOf(r.url);
  let path = '';
  try {
    path = new URL(r.url).pathname;
  } catch {
    return { kind: 'ignore', reason: 'bad url' };
  }

  if (HLS_MIMES.has(mime)) return { kind: 'manifest', format: 'hls' };
  // A playlist is never served as XML, HTML or JSON: Dailymotion's ad schedule (VMAP) sits at
  // /cdn/manifest/video/<id>.m3u8 as application/xml and made an empty card (plan 063).
  if (ext === 'm3u8')
    return /(xml|html|json)$/.test(mime) && !DASH_MIMES.has(mime)
      ? { kind: 'ignore', reason: `${mime} at a .m3u8 address` }
      : { kind: 'manifest', format: 'hls' };
  if (DASH_MIMES.has(mime) || ext === 'mpd') return { kind: 'manifest', format: 'dash' };
  if (/\.isml?\/manifest$/i.test(path)) return { kind: 'manifest', format: 'smooth' };
  if (/\/(Fragments|FragmentInfo)\(/i.test(path)) return { kind: 'segment' };
  if (SEGMENT_MIMES.has(mime) || SEGMENT_EXTS.has(ext)) return { kind: 'segment' };

  const container =
    MIME_CONTAINERS[mime] ??
    (mime.startsWith('video/') || mime.startsWith('audio/') ? undefined : FILE_EXTS[ext]);
  const mediaMime = mime.startsWith('video/') || mime.startsWith('audio/');
  if (mediaMime || (container && (!mime || mime === 'application/octet-stream'))) {
    if (r.size !== undefined && r.size < opts.minFileBytes)
      return { kind: 'ignore', reason: 'small' };
    return container ? { kind: 'file', container } : { kind: 'file' };
  }

  // A media element loading a non-media type is a disguised file (D2): sniff its first bytes.
  if (r.requestType === 'media') return { kind: 'sniff' };
  if (
    (mime === '' || mime === 'application/octet-stream' || mime === 'binary/octet-stream') &&
    r.size !== undefined &&
    r.size >= opts.minSniffBytes
  )
    return { kind: 'sniff' };
  return { kind: 'ignore', reason: mime || 'no type' };
}

export type Sniffed =
  | { kind: 'file'; container: Container }
  | { kind: 'manifest'; format: 'hls' | 'dash' | 'smooth' }
  | null;

const ascii = (b: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...b.subarray(start, Math.min(end, b.length)));

/** Identifies a container or manifest from its first bytes (≥ 16; 64 recommended). */
export function sniff(b: Uint8Array): Sniffed {
  if (b.length < 4) return null;
  if (ascii(b, 4, 8) === 'ftyp') {
    const brand = ascii(b, 8, 12);
    if (brand === 'qt  ') return { kind: 'file', container: 'mov' };
    if (brand.startsWith('M4A')) return { kind: 'file', container: 'm4a' };
    return { kind: 'file', container: 'mp4' };
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3)
    return { kind: 'file', container: ascii(b, 0, 64).includes('webm') ? 'webm' : 'mkv' };
  const head = ascii(b, 0, 64);
  if (head.startsWith('FLV')) return { kind: 'file', container: 'flv' };
  if (head.startsWith('OggS')) return { kind: 'file', container: 'ogg' };
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WAVE')
    return { kind: 'file', container: 'wav' };
  if (head.startsWith('ID3') || (b[0] === 0xff && ((b[1] ?? 0) & 0xe6) === 0xe2))
    return { kind: 'file', container: 'mp3' };
  if (b[0] === 0xff && ((b[1] ?? 0) & 0xf6) === 0xf0) return { kind: 'file', container: 'aac' };
  if (b[0] === 0x47 && (b.length <= 188 || b[188] === 0x47))
    return { kind: 'file', container: 'ts' };
  const text = head.replace(/^﻿/, '').trimStart();
  if (text.startsWith('#EXTM3U')) return { kind: 'manifest', format: 'hls' };
  if (text.startsWith('<MPD') || (text.startsWith('<?xml') && head.includes('<MPD')))
    return { kind: 'manifest', format: 'dash' };
  if (head.includes('<SmoothStreamingMedia')) return { kind: 'manifest', format: 'smooth' };
  return null;
}

/** A stream a site's own API answer names (plan 063). */
export interface NamedStream {
  url: string;
  kind: 'hls' | 'dash';
  title?: string;
  /** seconds */
  duration?: number;
  poster?: string;
}

const STREAM_HINT = /\.(?:m3u8|mpd)\b/i;
const streamKind = (value: string): 'hls' | 'dash' | null => {
  if (!/^https?:\/\//i.test(value) || value.length > 4096) return null;
  try {
    const ext = /\.([a-z0-9]+)$/i.exec(new URL(value).pathname)?.[1]?.toLowerCase();
    return ext === 'm3u8' ? 'hls' : ext === 'mpd' ? 'dash' : null;
  } catch {
    return null;
  }
};

/**
 * Streams named inside a JSON API answer (plan 063): a player that asks its site "what do I
 * play?" gets the playlist address before it plays — or without ever playing, in a hidden tab.
 * Each stream takes the title, duration and picture of the nearest object around it that has
 * them. An answer naming more than `max` streams is a feed or a list, not the page's video:
 * nothing is returned. Subtitle playlists are left to the stream that lists them.
 */
export function streamsInJson(text: string, max = 3): NamedStream[] {
  if (!STREAM_HINT.test(text)) return [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const out = new Map<string, NamedStream>();
  type Near = { title?: string; duration?: number; poster?: string };
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const visit = (node: unknown, near: Near, key: string, depth: number): void => {
    if (depth > 12 || out.size > max) return;
    if (typeof node === 'string') {
      const kind = streamKind(node);
      if (!kind || /subtitle|caption|thumb|preview|storyboard/i.test(key)) return;
      if (/\/subtitles?\//i.test(node)) return;
      if (!out.has(node)) out.set(node, { url: node, kind, ...near });
      return;
    }
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const x of node) visit(x, near, key, depth + 1);
      return;
    }
    const o = node as Record<string, unknown>;
    const here: Near = { ...near };
    const title = str(o.title) ?? str(o.name);
    if (title && title.length <= 300) here.title = title;
    const duration = typeof o.duration === 'number' ? o.duration : Number.NaN;
    if (duration > 0 && duration < 86_400 * 2) here.duration = duration;
    const poster = str(o.poster) ?? str(o.poster_url) ?? str(o.thumbnail_url) ?? str(o.thumbnail);
    if (poster && /^https?:\/\//i.test(poster)) here.poster = poster;
    for (const [k, v] of Object.entries(o))
      visit(v, here, /subtitle|caption/i.test(key) ? key : k, depth + 1);
  };
  visit(data, {}, '', 0);
  return out.size > max ? [] : [...out.values()];
}

// Plan 111: shared with the content script's link scan (one rule for both).
export { qualityKey } from './normalize.ts';
