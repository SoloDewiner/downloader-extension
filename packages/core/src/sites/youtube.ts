// YouTube (plan 015). The web player streams with SABR: its formats carry no URLs a client
// can fetch without the player's own protocol and tokens, so a YouTube video is recorded
// from what the player appends to MSE (plan 010). This reads the player response the page
// already holds — title, qualities, audio languages, captions — and names the quality the
// player should be held at while recording.
import { type Rendition, stableId, type Track } from '../detect/model.ts';

interface Format {
  itag: number;
  mimeType: string;
  bitrate?: number;
  averageBitrate?: number;
  width?: number;
  height?: number;
  fps?: number;
  qualityLabel?: string;
  contentLength?: string;
  audioTrack?: { id: string; displayName?: string; audioIsDefault?: boolean };
  /** "Stable volume" (dynamic range compressed) twin of an audio itag: same itag, own stream. */
  isDrc?: boolean;
  /** "Voice boost" twin (vocals raised over the background): same itag again, own stream. */
  isVb?: boolean;
}

export interface PlayerResponse {
  playabilityStatus?: { status?: string; reason?: string };
  videoDetails?: {
    videoId?: string;
    title?: string;
    author?: string;
    lengthSeconds?: string;
    isLive?: boolean;
    isLiveContent?: boolean;
    thumbnail?: { thumbnails?: { url: string; width?: number }[] };
  };
  streamingData?: { adaptiveFormats?: Format[]; formats?: Format[]; drmFamilies?: unknown[] };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: {
        baseUrl: string;
        languageCode: string;
        name?: { simpleText?: string; runs?: { text: string }[] };
        kind?: string;
      }[];
    };
  };
}

export interface SiteMedia {
  site: { name: string; id: string };
  /** Canonical URL: the Media's identity. */
  url: string;
  title?: string;
  author?: string;
  thumbnail?: string;
  duration?: number;
  live: boolean;
  drm: boolean;
  /** Why it can't be recorded (age gate, private, region), from playabilityStatus. */
  blocked?: string;
  renditions: Rendition[];
  tracks: Track[];
}

const codecsOf = (mime: string) => /codecs="([^"]+)"/.exec(mime)?.[1];

/** The player's quality label for a height (setPlaybackQualityRange). */
export function youtubeQuality(height: number): string {
  if (height >= 4320) return 'highres';
  if (height >= 2160) return 'hd2160';
  if (height >= 1440) return 'hd1440';
  if (height >= 1080) return 'hd1080';
  if (height >= 720) return 'hd720';
  if (height >= 480) return 'large';
  if (height >= 360) return 'medium';
  if (height >= 240) return 'small';
  return 'tiny';
}

export function youtubeMedia(r: PlayerResponse): SiteMedia | undefined {
  const d = r.videoDetails;
  if (!d?.videoId) return undefined;
  const url = `https://www.youtube.com/watch?v=${d.videoId}`;
  const all = [...(r.streamingData?.adaptiveFormats ?? []), ...(r.streamingData?.formats ?? [])];
  // Adaptive only: progressive itags (18…) carry both and are low quality.
  const adaptive = r.streamingData?.adaptiveFormats ?? [];
  const video = adaptive.filter((f) => f.mimeType.startsWith('video/') && f.height);
  const audio = adaptive.filter((f) => f.mimeType.startsWith('audio/'));
  void all;
  const defaultLang = audio.find((f) => f.audioTrack?.audioIsDefault)?.audioTrack?.id;
  const inDefault = audio.filter((f) => !defaultLang || f.audioTrack?.id === defaultLang);
  const bestAudio = [...inDefault]
    .filter((f) => !f.isDrc && !f.isVb)
    .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0))[0];
  // One rendition per video format (itag): height, fps and codec are all choices (msg 008).
  const renditions = video
    .map((f): Rendition => {
      const ren: Rendition = {
        id: stableId('r', `${url}#itag${f.itag}`),
        uri: `yt:itag:${f.itag}`,
      };
      if (f.width && f.height) Object.assign(ren, { width: f.width, height: f.height });
      if (f.fps) ren.fps = f.fps;
      const codecs = codecsOf(f.mimeType);
      if (codecs) ren.codecs = codecs;
      const bw = f.averageBitrate ?? f.bitrate;
      if (bw) ren.bandwidth = bw;
      const size = Number(f.contentLength ?? 0) + Number(bestAudio?.contentLength ?? 0);
      if (size) ren.estimatedSize = size;
      if (/HDR/i.test(f.qualityLabel ?? '')) ren.hdr = true;
      return ren;
    })
    .sort(
      (a, b) =>
        (b.height ?? 0) - (a.height ?? 0) ||
        (b.fps ?? 0) - (a.fps ?? 0) ||
        (b.bandwidth ?? 0) - (a.bandwidth ?? 0),
    );
  // One track per audio format (itag): every bitrate, codec and language is a choice.
  const tracks: Track[] = audio
    .map((f): Track => {
      // Dubbed languages and the stable-volume / voice-boost twins all share the itag: a track
      // is itag + those flags + language track (plan 054 — without them every dub of a video
      // was one id, all chosen at once).
      const key = `${f.itag}${f.isDrc ? ':drc' : ''}${f.isVb ? ':vb' : ''}`;
      const at = f.audioTrack?.id;
      const t: Track = {
        id: stableId('t', `${url}#audio#itag${key}${at ? `#${at}` : ''}`),
        type: 'audio',
        uri: `yt:itag:${key}${at ? `;at=${at}` : ''}`,
      };
      const codecs = codecsOf(f.mimeType);
      if (codecs) t.codecs = codecs;
      const bw = f.averageBitrate ?? f.bitrate;
      if (bw) t.bandwidth = bw;
      const lang = f.audioTrack?.id.split('.')[0];
      if (lang) t.lang = lang;
      const kind = /opus/.test(codecs ?? '')
        ? 'Opus'
        : /mp4a/.test(codecs ?? '')
          ? 'AAC'
          : (codecs ?? 'audio');
      t.name = `${f.audioTrack?.displayName ? `${f.audioTrack.displayName} · ` : ''}${kind} ${Math.round((bw ?? 0) / 1000)} kbps${f.isDrc ? ' · stable volume' : ''}${f.isVb ? ' · voice boost' : ''}`;
      if (f === bestAudio) t.isDefault = true;
      return t;
    })
    .sort(
      (a, b) =>
        Number(!!b.isDefault) - Number(!!a.isDefault) || (b.bandwidth ?? 0) - (a.bandwidth ?? 0),
    );
  for (const c of r.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []) {
    const name = c.name?.simpleText ?? c.name?.runs?.map((x) => x.text).join('') ?? c.languageCode;
    tracks.push({
      id: stableId('t', `${url}#cc#${c.languageCode}#${c.kind ?? ''}`),
      type: 'subtitle',
      uri: captionUrl(c.baseUrl),
      lang: c.languageCode,
      name: c.kind === 'asr' ? `${name} (auto)` : name,
    });
  }
  const thumbs = d.thumbnail?.thumbnails ?? [];
  const thumb = [...thumbs].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url;
  const out: SiteMedia = {
    site: { name: 'youtube', id: d.videoId },
    url,
    live: !!d.isLive,
    drm: !!r.streamingData?.drmFamilies?.length,
    renditions,
    tracks,
  };
  if (d.title) out.title = d.title;
  if (d.author) out.author = d.author;
  if (thumb) out.thumbnail = thumb;
  if (d.lengthSeconds && !d.isLive) out.duration = Number(d.lengthSeconds);
  const status = r.playabilityStatus?.status;
  if (status && status !== 'OK') out.blocked = r.playabilityStatus?.reason ?? status;
  return out;
}

/** A format the extension can fetch directly (ANDROID_VR player response, plan 030). */
export interface YoutubeDirectFormat {
  itag: number;
  drc?: boolean;
  vb?: boolean;
  /** The language track (`en.4`) of an audio format, when the video has several. */
  audioTrack?: string;
  bitrate?: number;
  url: string;
  mimeType: string;
  contentLength?: number;
  height?: number;
}

/** The ANDROID_VR player response's fetchable formats. */
export function youtubeDirectFormats(r: {
  streamingData?: { adaptiveFormats?: (Format & { url?: string })[] };
}): YoutubeDirectFormat[] {
  return (r.streamingData?.adaptiveFormats ?? [])
    .filter((f): f is Format & { url: string } => typeof f.url === 'string')
    .map((f) => {
      const d: YoutubeDirectFormat = { itag: f.itag, url: f.url, mimeType: f.mimeType };
      if (f.isDrc) d.drc = true;
      if (f.isVb) d.vb = true;
      if (f.audioTrack?.id) d.audioTrack = f.audioTrack.id;
      if (f.bitrate) d.bitrate = f.bitrate;
      if (f.contentLength) d.contentLength = Number(f.contentLength);
      if (f.height) d.height = f.height;
      return d;
    });
}

/** Caption tracks of a player response, as fetchable WebVTT URLs. */
export function youtubeCaptions(
  r: PlayerResponse,
): { lang: string; auto: boolean; name: string; url: string }[] {
  return (r.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []).map((c) => ({
    lang: c.languageCode,
    auto: c.kind === 'asr',
    name: c.name?.simpleText ?? c.name?.runs?.map((x) => x.text).join('') ?? c.languageCode,
    url: captionUrl(c.baseUrl),
  }));
}

const YT_URI = /^yt:itag:(\d+)(:drc)?(:vb)?(?:;at=([\w.-]+))?$/;

/** The itag behind a rendition/track uri (`yt:itag:137`, `yt:itag:140:drc`, `yt:itag:251;at=ar.3`). */
export const youtubeItag = (uri?: string) => {
  const m = YT_URI.exec(uri ?? '');
  return m ? Number(m[1]) : undefined;
};

/** Matching key of a format: itag plus its stable-volume and voice-boost flags. */
export const youtubeFormatKey = (uri?: string) => {
  const m = YT_URI.exec(uri ?? '');
  return m ? `${m[1]}${m[2] ?? ''}${m[3] ?? ''}` : undefined;
};

/** The same key, from a direct format. */
export const youtubeDirectKey = (f: { itag: number; drc?: boolean; vb?: boolean }) =>
  `${f.itag}${f.drc ? ':drc' : ''}${f.vb ? ':vb' : ''}`;

/**
 * A caption track's address asking for WebVTT. The page's own address can already name a format
 * (`fmt=srv3`, seen logged in — plan 097): the first `fmt` wins, so it is replaced, not added to.
 */
export function captionUrl(baseUrl: string): string {
  const bare = baseUrl.replace(/([?&])fmt=[^&]*(&|$)/, (_, a: string, b: string) => (b ? a : ''));
  return `${bare}${bare.includes('?') ? '&' : '?'}fmt=vtt`;
}

/** The language track (`ar.3`) of an audio track uri, when the video has several. */
export const youtubeAudioTrack = (uri?: string) => YT_URI.exec(uri ?? '')?.[4];

/** Request body for the ANDROID_VR player, built from the page's own InnerTube context. */
export function androidVrPlayerRequest(
  context: { client: Record<string, unknown> } & Record<string, unknown>,
  videoId: string,
  signatureTimestamp?: number,
): unknown {
  return {
    context: {
      ...context,
      client: {
        ...context.client,
        clientName: 'ANDROID_VR',
        clientVersion: '1.65.10',
        androidSdkVersion: 32,
        osName: 'Android',
        osVersion: '12L',
      },
    },
    videoId,
    ...(signatureTimestamp
      ? { playbackContext: { contentPlaybackContext: { signatureTimestamp } } }
      : {}),
  };
}
