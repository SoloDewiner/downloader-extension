// What to fetch for a segmented download (plan 008): per output track, either an HLS media
// playlist (Mediabunny's HLS reader walks it — keys, byte ranges, discontinuities) or the
// ordered byte pieces of a DASH Representation (init + fragments) that concatenate into one
// fragmented MP4.
import { parse as parseMpd } from 'mpd-parser';
import type { ByteRange } from '../manifest/parse.ts';
import {
  parseSmoothManifest,
  type SmoothLevel,
  type SmoothStream,
  smoothPieces,
} from './smooth.ts';

export interface Piece {
  url: string;
  range?: ByteRange;
}

export type TrackSource =
  /** An HLS media playlist. */
  | { via: 'hls'; url: string }
  /** Init + fragments of one DASH Representation, concatenated in order. */
  | { via: 'pieces'; pieces: Piece[] }
  /** Bare Smooth fragments of one stream at one quality level, parsed into packets. */
  | { via: 'smooth'; stream: SmoothStream; level: SmoothLevel; pieces: Piece[] };

export interface PlannedTrack {
  /** What to take from this source: a muxed HLS variant gives both unless audio comes separately. */
  take: ('video' | 'audio')[];
  source: TrackSource;
  lang?: string;
  name?: string;
}

export interface SubtitlePlan {
  /** A WebVTT/SRT file, or an HLS playlist of WebVTT segments. */
  url: string;
  lang?: string;
  name?: string;
}

/** The file type asked for (plan 042); absent = whatever fits the codecs best. */
export interface OutputChoice {
  /** Video files. MKV holds anything; MP4 and WebM only what fits them. */
  container?: 'mp4' | 'mkv' | 'webm';
  /** Audio-only files. MP3 and Opus are converted to when the sound isn't already that. */
  audio?: 'm4a' | 'opus' | 'mp3';
  /** MP3 conversions: bits per second. */
  mp3Bitrate?: number;
}

/** What the user picked from a Media (stored on the Job). */
export interface StreamSelection {
  /** `files`: separate whole files (a site's direct video/audio formats), fetched in ranges. */
  format: 'hls' | 'dash' | 'smooth' | 'files';
  /**
   * HLS: the variant's media playlist (or the source itself when it is a media playlist).
   * DASH: Representation id. Smooth: the video QualityLevel's bitrate.
   */
  video?: string;
  /**
   * HLS: alternate-audio playlist URI. DASH: Representation id. Smooth: StreamIndex name.
   * Absent = audio muxed in the video (HLS), the default/first audio (DASH, Smooth).
   */
  audio?: { uri: string; lang?: string; name?: string };
  subtitles?: SubtitlePlan[];
  height?: number;
  /** Audio only: no video track in the output (M4A/MP3/…). */
  audioOnly?: boolean;
  /** Video only: no sound in the output. */
  videoOnly?: boolean;
  /** `files`: byte size per URL, so a file is fetched as parallel ranges. */
  sizes?: Record<string, number>;
  /** `files`: `video` is one file holding picture and sound (a plain MP4 being converted). */
  muxed?: boolean;
  /** The file type to write (plan 042). */
  output?: OutputChoice;
  /** Plan 060: only the subtitle files, no picture or sound. */
  subtitlesOnly?: boolean;
  /** Plan 060: convert subtitles to this format (default: as the site sends them). */
  subtitleFormat?: 'vtt' | 'srt';
  /**
   * Plan 081: YouTube over SABR. `video`/`audio` are then `sabr:video`/`sabr:audio`, and the
   * extension's loader fetches them through YouTube's stream protocol with these inputs.
   */
  sabr?: SabrInputs;
}

/** What a SABR fetch needs, read from the YouTube page (plan 081). */
export interface SabrInputs {
  /** The stream URL as the page's player posts to it (already deciphered by the player). */
  url: string;
  /** playerConfig…videoPlaybackUstreamerConfig (base64). */
  ustreamerConfig: string;
  /** The player's own last SABR request body (base64): client info + PO token come from it. */
  requestBody?: string;
  /** The video's adaptive formats, in googlevideo's SabrFormat shape. */
  formats: Record<string, unknown>[];
  durationMs: number;
  videoItag?: number;
  audioItag?: number;
  /** Dubbed/alternate audio: the format's audioTrack.id. */
  audioTrackId?: string;
  /** Stable-volume twin of the audio itag. */
  audioDrc?: boolean;
  clientVersion?: string;
}

/** Ranges of one file: `part` bytes each (whole file when its size is unknown). */
export function filePieces(url: string, size: number | undefined, part = 8 * 1024 * 1024): Piece[] {
  return pieces(url, size, part);
}

function pieces(url: string, size: number | undefined, part = 8 * 1024 * 1024): Piece[] {
  if (!size) return [{ url }];
  const out: Piece[] = [];
  for (let offset = 0; offset < size; offset += part)
    out.push({ url, range: { offset, length: Math.min(part, size - offset) } });
  return out;
}

/** Separate video and audio files (format `files`). */
export function planFiles(sel: StreamSelection): PlannedTrack[] {
  const tracks: PlannedTrack[] = [];
  // SABR (plan 081) delivers each file as one stream: one whole piece, never ranges.
  const filePieces = (url: string, size?: number) => pieces(url, sel.sabr ? undefined : size);
  if (sel.video && sel.muxed)
    tracks.push({
      take: sel.audioOnly ? ['audio'] : sel.videoOnly ? ['video'] : ['video', 'audio'],
      source: { via: 'pieces', pieces: filePieces(sel.video, sel.sizes?.[sel.video]) },
    });
  else if (sel.video && !sel.audioOnly)
    tracks.push({
      take: ['video'],
      source: { via: 'pieces', pieces: filePieces(sel.video, sel.sizes?.[sel.video]) },
    });
  if (sel.audio && !sel.videoOnly) {
    const t: PlannedTrack = {
      take: ['audio'],
      source: { via: 'pieces', pieces: filePieces(sel.audio.uri, sel.sizes?.[sel.audio.uri]) },
    };
    if (sel.audio.lang) t.lang = sel.audio.lang;
    if (sel.audio.name) t.name = sel.audio.name;
    tracks.push(t);
  }
  if (!tracks.length) throw new Error('nothing selected to download');
  return tracks;
}

export function planHls(sel: StreamSelection, sourceUrl: string): PlannedTrack[] {
  const video = sel.video ?? sourceUrl;
  const tracks: PlannedTrack[] = [];
  if (!sel.audio || !sel.audioOnly)
    tracks.push({
      take: sel.audioOnly ? ['audio'] : sel.audio || sel.videoOnly ? ['video'] : ['video', 'audio'],
      source: { via: 'hls', url: video },
    });
  if (sel.audio && !sel.videoOnly) {
    const t: PlannedTrack = { take: ['audio'], source: { via: 'hls', url: sel.audio.uri } };
    if (sel.audio.lang) t.lang = sel.audio.lang;
    if (sel.audio.name) t.name = sel.audio.name;
    tracks.push(t);
  }
  return tracks;
}

interface MpdSegment {
  resolvedUri: string;
  byterange?: ByteRange;
  map?: { resolvedUri: string; byterange?: ByteRange };
}
interface MpdPlaylist {
  attributes: { NAME?: string; BANDWIDTH?: number };
  segments: MpdSegment[];
  sidx?: { resolvedUri: string; map?: { resolvedUri: string; byterange?: ByteRange } };
}

const sameRange = (a?: ByteRange, b?: ByteRange) =>
  a?.offset === b?.offset && a?.length === b?.length;

/** Init + segment pieces of one Representation; an init repeated across periods is written once. */
function piecesOf(p: MpdPlaylist): Piece[] {
  // SegmentBase (on-demand profile): one self-contained fragmented file.
  if (!p.segments.length && p.sidx) return [{ url: p.sidx.resolvedUri }];
  const out: Piece[] = [];
  let lastInit: Piece | undefined;
  for (const s of p.segments) {
    if (s.map) {
      const init: Piece = { url: s.map.resolvedUri };
      if (s.map.byterange) init.range = { ...s.map.byterange };
      if (!lastInit || lastInit.url !== init.url || !sameRange(lastInit.range, init.range))
        out.push(init);
      lastInit = init;
    }
    const piece: Piece = { url: s.resolvedUri };
    if (s.byterange) piece.range = { ...s.byterange };
    out.push(piece);
  }
  return out;
}

export function planDash(sel: StreamSelection, text: string, url: string): PlannedTrack[] {
  const m = parseMpd(text, { manifestUri: url }) as unknown as {
    playlists: MpdPlaylist[];
    mediaGroups: {
      AUDIO?: Record<string, Record<string, { language?: string; playlists: MpdPlaylist[] }>>;
    };
  };
  const tracks: PlannedTrack[] = [];
  const video = sel.video
    ? m.playlists.find((p) => p.attributes.NAME === sel.video)
    : [...m.playlists].sort(
        (a, b) => (b.attributes.BANDWIDTH ?? 0) - (a.attributes.BANDWIDTH ?? 0),
      )[0];
  if (sel.video && !video) throw new Error(`DASH: no Representation ${sel.video}`);
  if (video && !sel.audioOnly)
    tracks.push({ take: ['video'], source: { via: 'pieces', pieces: piecesOf(video) } });
  const audios = Object.values(m.mediaGroups.AUDIO ?? {}).flatMap((g) =>
    Object.entries(g).flatMap(([name, e]) =>
      e.playlists.map((p) => ({ name, lang: e.language, p })),
    ),
  );
  const audio = sel.audio ? audios.find((a) => a.p.attributes.NAME === sel.audio?.uri) : undefined;
  if (sel.audio && !audio) throw new Error(`DASH: no audio Representation ${sel.audio.uri}`);
  if (audio && !sel.videoOnly) {
    const t: PlannedTrack = {
      take: ['audio'],
      source: { via: 'pieces', pieces: piecesOf(audio.p) },
    };
    const lang = sel.audio?.lang ?? audio.lang;
    if (lang) t.lang = lang;
    t.name = sel.audio?.name ?? audio.name;
    tracks.push(t);
  }
  return tracks;
}

export function planSmooth(sel: StreamSelection, text: string, url: string): PlannedTrack[] {
  if (/<Protection\b/.test(text)) throw new Error('Protected (DRM): not downloadable');
  const streams = parseSmoothManifest(text);
  const best = (s: SmoothStream) => [...s.levels].sort((a, b) => b.bitrate - a.bitrate)[0];
  const tracks: PlannedTrack[] = [];
  const video = streams.find((s) => s.type === 'video');
  if (video && !sel.audioOnly) {
    const level = sel.video
      ? video.levels.find((l) => String(l.bitrate) === sel.video)
      : best(video);
    if (!level) throw new Error(`Smooth: no video quality ${sel.video}`);
    tracks.push({
      take: ['video'],
      source: { via: 'smooth', stream: video, level, pieces: smoothPieces(video, level, url) },
    });
  }
  const audios = streams.filter((s) => s.type === 'audio');
  const audio = sel.audio ? audios.find((s) => s.name === sel.audio?.uri) : audios[0];
  if (sel.audio && !audio) throw new Error(`Smooth: no audio stream ${sel.audio.uri}`);
  const level = audio && best(audio);
  if (audio && level && !sel.videoOnly) {
    const t: PlannedTrack = {
      take: ['audio'],
      source: { via: 'smooth', stream: audio, level, pieces: smoothPieces(audio, level, url) },
      name: sel.audio?.name ?? audio.name,
    };
    const lang = sel.audio?.lang ?? audio.lang;
    if (lang) t.lang = lang;
    tracks.push(t);
  }
  return tracks;
}
