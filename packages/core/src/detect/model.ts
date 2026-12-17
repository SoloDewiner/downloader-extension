// The media model every detector feeds and every surface reads (docs/research/05 decision 2):
// one Media per video, holding every Source and piece of Evidence that belongs to it.

export type SourceKind =
  | 'file'
  | 'hls'
  | 'dash'
  | 'smooth'
  | 'mse'
  | 'element'
  | 'webrtc'
  | 'canvas';

export type Container =
  | 'mp4'
  | 'm4a'
  | 'mov'
  | 'webm'
  | 'mkv'
  | 'flv'
  | 'mp3'
  | 'ogg'
  | 'wav'
  | 'ts'
  | 'aac';

export interface Evidence {
  via: 'network' | 'element' | 'hook' | 'config' | 'dom' | 'probe';
  /** epoch ms */
  at: number;
  frameId: number;
  /** e.g. the MIME the server claimed, or the webRequest resource type. */
  detail?: string;
}

/** Request headers the site insisted on; replayed for our own requests (plan 007). */
export interface SourceHeaders {
  referer?: string;
  origin?: string;
}

export interface Source {
  id: string;
  kind: SourceKind;
  url: string;
  /** Normalised URL used for identity (normalizeUrl). */
  key: string;
  /** Key of the address a redirect started from — the same file (plan 102). */
  from?: string;
  /** Role inside its Media: the entry point, or something a manifest references. */
  role: 'primary' | 'variant';
  mime?: string;
  container?: Container;
  /** Total bytes when the server said (Content-Length / Content-Range total). */
  size?: number;
  headers: SourceHeaders;
  evidence: Evidence[];
}

export interface Rendition {
  id: string;
  /** Absolute URL of this rendition's media playlist (HLS) or its Representation id (DASH). */
  uri?: string;
  /** HLS AUDIO group it plays with. */
  audioGroup?: string;
  /** HLS redundant streams: the same variant at other addresses (plan 071). */
  backups?: string[];
  width?: number;
  height?: number;
  fps?: number;
  codecs?: string;
  bandwidth?: number;
  /** bytes, = bandwidth × duration / 8 when both are known */
  estimatedSize?: number;
  /** bytes, exact: the site or the server said (file renditions, plans 078/079) */
  size?: number;
  hdr?: boolean;
}

export interface Track {
  id: string;
  type: 'audio' | 'subtitle';
  /** Absolute URL of the track's playlist/file, or the DASH Representation id. */
  uri?: string;
  group?: string;
  codecs?: string;
  bandwidth?: number;
  lang?: string;
  name?: string;
  isDefault?: boolean;
}

export interface Media {
  id: string;
  /** Identity: key of the primary source. */
  key: string;
  kind: SourceKind;
  title?: string;
  pageUrl?: string;
  thumbnail?: string;
  /** seconds */
  duration?: number;
  /** Protected (DRM): listed, never downloadable (learnings/003). */
  drm: boolean;
  live?: boolean;
  sources: Source[];
  renditions: Rendition[];
  tracks: Track[];
  /** What it is when not plain video/audio inferred from type (plans 057, 059, 060). */
  content?: 'video' | 'audio' | 'image' | 'subtitle';
  /** Found by a site extractor (plan 015): which site, and its id for the video there. */
  site?: { name: string; id: string };
  /** Plan 078: the site named the page's own content and this is not it (set by list()). */
  offPage?: boolean;
  /** Plan 102: the site named this as the page's own content (set by list()); never too small. */
  claimed?: boolean;
  /** Plan 063: found before the page moved on in-app and not seen since (set by list()). */
  earlier?: boolean;
  /** Plan 105: a manifest that holds nothing playable (a DASH thumbnail track only). Never listed. */
  empty?: boolean;
  /** Frames the evidence came from; the Media goes when all of them navigate away. */
  frames: number[];
  firstSeen: number;
  lastSeen: number;
}

/** Short stable id from a string (FNV-1a, 32-bit, base36). */
/**
 * The number a quality is called by: the short side, so a portrait 720×1280 video is "720p"
 * as on the sites themselves (plan 028), and landscape stays its height.
 * Parses string heights like "1080p" to numbers.
 */
export const shortSide = (r: {
  width?: number | string;
  height?: number | string;
}): number | undefined => {
  const h = typeof r.height === 'string' ? parseInt(r.height, 10) : r.height;
  const w = typeof r.width === 'string' ? parseInt(r.width, 10) : r.width;
  return w && h ? Math.min(w, h) : h;
};

export function stableId(prefix: string, s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${prefix}_${(h >>> 0).toString(36)}`;
}
