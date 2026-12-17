// YouTube downloads (plan 030, hybrid route — docs/research/08): pick the exact video and
// audio formats asked for, ask the YouTube page's own session for directly fetchable URLs
// (ANDROID_VR), probe them, and download those files; when YouTube won't hand them out for
// this video, record what its player streams instead (plans 010/015), with a note saying so.
import {
  type Media,
  type Rendition,
  type StreamSelection,
  type Track,
  type YoutubeDirectFormat,
  youtubeAudioTrack,
  youtubeDirectKey,
  youtubeFormatKey,
  youtubeItag,
} from '@downloader-extension/core';
import type { ResolveRequest, ResolveResponse } from '../hook/protocol.ts';

/** `sabr` (plan 081): YouTube's stream protocol only, no ANDROID_VR attempt first. */
export type YoutubeRoute = 'auto' | 'direct' | 'sabr' | 'record';

export interface YoutubeChoice {
  rendition?: Rendition;
  audio?: Track;
  /** The audio is in the video's original language (not a dub). */
  audioOriginal?: boolean;
  subtitles?: Track[];
  audioOnly?: boolean;
  videoOnly?: boolean;
  /** Plan 060: only the captions, as files. */
  subtitlesOnly?: boolean;
  subtitleFormat?: 'vtt' | 'srt';
}

/** The rendition/track asked for, or the defaults: best video, the default audio. */
export function youtubeChoice(
  media: Media,
  input: {
    renditionId?: string;
    audioTrackId?: string;
    audioOnly?: boolean;
    videoOnly?: boolean;
    subtitleTrackIds?: string[];
    subtitlesOnly?: boolean;
    subtitleFormat?: 'vtt' | 'srt';
  },
): YoutubeChoice {
  const rendition = input.renditionId
    ? media.renditions.find((r) => r.id === input.renditionId)
    : media.renditions[0];
  if (input.renditionId && !rendition) throw new Error(`no rendition ${input.renditionId}`);
  const audios = media.tracks.filter((t) => t.type === 'audio');
  const audio = input.audioTrackId
    ? audios.find((t) => t.id === input.audioTrackId)
    : (audios.find((t) => t.isDefault) ?? audios[0]);
  if (input.audioTrackId && !audio) throw new Error(`no audio track ${input.audioTrackId}`);
  const c: YoutubeChoice = {};
  if (rendition && !input.audioOnly) c.rendition = rendition;
  if (audio && !input.videoOnly) {
    c.audio = audio;
    const lang = youtubeAudioTrack(audio.uri);
    const original = youtubeAudioTrack(audios.find((t) => t.isDefault)?.uri);
    c.audioOriginal = !lang || lang === original;
  }
  const subs = media.tracks.filter(
    (t) => t.type === 'subtitle' && input.subtitleTrackIds?.includes(t.id),
  );
  if (subs.length) c.subtitles = subs;
  if (input.audioOnly) c.audioOnly = true;
  if (input.videoOnly) c.videoOnly = true;
  if (input.subtitleFormat) c.subtitleFormat = input.subtitleFormat;
  if (input.subtitlesOnly) {
    if (!subs.length) throw new Error('choose at least one subtitle track');
    delete c.rendition;
    delete c.audio;
    c.subtitlesOnly = true;
  }
  return c;
}

/** Asks the YouTube page (its hook) for direct formats. */
export async function resolveDirect(tabId: number, videoId: string): Promise<ResolveResponse> {
  const req: ResolveRequest = { id: crypto.randomUUID(), site: 'youtube', videoId };
  try {
    return (await browser.tabs.sendMessage(
      tabId,
      { resolve: req },
      { frameId: 0 },
    )) as ResolveResponse;
  } catch (e) {
    return { id: req.id, error: `the YouTube page is not reachable (${String(e)})` };
  }
}

/**
 * True when YouTube really serves the file. The first byte is no proof: for some videos the
 * direct URL answers bytes 0-0 and refuses every later range with 403 (plan 054, measured on a
 * 24-min video) — so one byte well inside the file is asked for too, never from the cache.
 */
async function answers(url: string, size?: number): Promise<boolean> {
  const at = size && size > 1 ? Math.min(size - 1, Math.max(1, Math.floor(size / 2))) : 0;
  for (const offset of at ? [0, at] : [0]) {
    try {
      const res = await fetch(url, {
        headers: { Range: `bytes=${offset}-${offset}` },
        cache: 'no-store',
      });
      void res.body?.cancel();
      if (res.status !== 206 && res.status !== 200) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * A direct selection for the choice, or why not. The ANDROID_VR list can lack an itag the web
 * player offered (AV1, HDR): then the same height in another codec, and the note says so.
 */
export async function directSelection(
  choice: YoutubeChoice,
  formats: YoutubeDirectFormat[],
  captions: NonNullable<ResolveResponse['captions']> = [],
): Promise<{ sel?: StreamSelection; note?: string; why?: string }> {
  const byItag = new Map(formats.filter((f) => !f.drc && !f.vb).map((f) => [f.itag, f]));
  const notes: string[] = [];
  let video: YoutubeDirectFormat | undefined;
  if (choice.rendition) {
    video = byItag.get(youtubeItag(choice.rendition.uri) ?? -1);
    if (!video) {
      const h = choice.rendition.height;
      video = formats
        .filter((f) => f.mimeType.startsWith('video/') && f.height === h)
        .sort((a, b) => (b.contentLength ?? 0) - (a.contentLength ?? 0))[0];
      if (!video) return { why: `${h}p isn't available for direct download` };
      notes.push(
        `${h}p in another codec (${video.mimeType.split(';')[0]}) — the asked one isn't served directly`,
      );
    }
  }
  let audio: YoutubeDirectFormat | undefined;
  if (choice.audio) {
    const want = choice.audio;
    const lang = youtubeAudioTrack(want.uri);
    // Only formats in the asked language: a dub shares its itag with the original, so an
    // itag match alone would save the wrong language. A direct list without language tracks
    // carries the original only.
    const pool = formats.filter(
      (f) =>
        f.mimeType.startsWith('audio/') &&
        (!lang || (f.audioTrack ? f.audioTrack === lang : !!choice.audioOriginal)),
    );
    if (!pool.length)
      return {
        why: lang
          ? `the ${want.name?.split(' · ')[0] ?? 'asked'} audio is only streamed to the player`
          : 'no audio is available for direct download',
      };
    const key = youtubeFormatKey(want.uri);
    audio = pool.find((f) => youtubeDirectKey(f) === key);
    if (!audio) {
      // Not served directly (e.g. "stable volume" twins): the nearest one in the same codec,
      // plain (not a stable-volume or voice-boost twin) unless that is all there is.
      const family = /opus/.test(want.codecs ?? '') ? 'audio/webm' : 'audio/mp4';
      const same = pool.filter((f) => f.mimeType.startsWith(family));
      const plain = same.filter((f) => !f.drc && !f.vb);
      audio = (plain.length ? plain : same).sort(
        (a, b) =>
          Math.abs((a.bitrate ?? 0) - (want.bandwidth ?? 0)) -
          Math.abs((b.bitrate ?? 0) - (want.bandwidth ?? 0)),
      )[0];
      if (!audio) return { why: 'no audio in this codec is available for direct download' };
      notes.push(
        `audio: ${want.name ?? 'the asked track'} isn't served directly — the nearest ${family === 'audio/webm' ? 'Opus' : 'AAC'} instead`,
      );
    }
  }
  for (const f of [video, audio])
    if (f && !(await answers(f.url, f.contentLength)))
      return { why: 'YouTube refused the direct download for this video' };
  const sel: StreamSelection = { format: 'files', sizes: {} };
  if (video) {
    sel.video = video.url;
    if (video.contentLength && sel.sizes) sel.sizes[video.url] = video.contentLength;
    if (choice.rendition?.height) sel.height = choice.rendition.height;
  }
  if (audio) {
    sel.audio = { uri: audio.url };
    if (choice.audio?.lang) sel.audio.lang = choice.audio.lang;
    if (audio.contentLength && sel.sizes) sel.sizes[audio.url] = audio.contentLength;
  }
  if (choice.audioOnly) sel.audioOnly = true;
  if (choice.videoOnly) sel.videoOnly = true;
  // Captions: the VR client's URLs (not PO-token gated), matched by language and auto/manual.
  if (choice.subtitles?.length)
    sel.subtitles = choice.subtitles.map((t) => {
      const auto = /\(auto\)$/.test(t.name ?? '');
      const vr = captions.find((c) => c.lang === t.lang && c.auto === auto);
      return {
        url: vr?.url ?? (t.uri as string),
        ...(t.lang ? { lang: t.lang } : {}),
        ...(t.name ? { name: t.name } : {}),
      };
    });
  if (choice.subtitleFormat) sel.subtitleFormat = choice.subtitleFormat;
  if (choice.subtitlesOnly) {
    sel.subtitlesOnly = true;
    delete sel.sizes;
  }
  const out: { sel: StreamSelection; note?: string } = { sel };
  if (notes.length) out.note = notes.join('; ');
  return out;
}

/** Asks the YouTube page for what a SABR fetch needs (plan 081). */
export async function resolveSabr(tabId: number, videoId: string): Promise<ResolveResponse> {
  const req: ResolveRequest = { id: crypto.randomUUID(), site: 'youtube', videoId, want: 'sabr' };
  try {
    return (await browser.tabs.sendMessage(
      tabId,
      { resolve: req },
      { frameId: 0 },
    )) as ResolveResponse;
  } catch (e) {
    return { id: req.id, error: `the YouTube page is not reachable (${String(e)})` };
  }
}

/**
 * Plan 081: the choice as a SABR fetch — the exact itags the card offered (every quality, dub,
 * stable-volume twin), fetched through YouTube's stream protocol: no playback, no reload.
 */
export function sabrSelection(
  choice: YoutubeChoice,
  inputs: NonNullable<ResolveResponse['sabr']>,
): { sel?: StreamSelection; why?: string } {
  type F = { itag?: number; contentLength?: number; audioTrackId?: string; isDrc?: boolean };
  const formats = inputs.formats as F[];
  const sabr: NonNullable<StreamSelection['sabr']> = { ...inputs };
  const sel: StreamSelection = { format: 'files', sizes: {} };
  if (choice.rendition) {
    const itag = youtubeItag(choice.rendition.uri);
    const f = formats.find((x) => x.itag === itag);
    if (!itag || !f) return { why: `${choice.rendition.height}p is not in the page's stream` };
    sabr.videoItag = itag;
    sel.video = 'sabr:video';
    if (f.contentLength && sel.sizes) sel.sizes[sel.video] = f.contentLength;
    if (choice.rendition.height) sel.height = choice.rendition.height;
  }
  if (choice.audio) {
    const itag = youtubeItag(choice.audio.uri);
    const track = youtubeAudioTrack(choice.audio.uri);
    const drc = /:drc/.test(choice.audio.uri ?? '');
    const f =
      formats.find(
        (x) => x.itag === itag && (!track || x.audioTrackId === track) && !!x.isDrc === drc,
      ) ?? formats.find((x) => x.itag === itag && (!track || x.audioTrackId === track));
    if (!itag || !f)
      return { why: `${choice.audio.name ?? 'the asked audio'} is not in the page's stream` };
    sabr.audioItag = itag;
    if (f.audioTrackId) sabr.audioTrackId = f.audioTrackId;
    if (f.isDrc) sabr.audioDrc = true;
    sel.audio = { uri: 'sabr:audio' };
    if (choice.audio.lang) sel.audio.lang = choice.audio.lang;
    if (f.contentLength && sel.sizes) sel.sizes[sel.audio.uri] = f.contentLength;
  }
  if (!sel.video && !sel.audio) return { why: 'nothing chosen' };
  if (choice.audioOnly) sel.audioOnly = true;
  if (choice.videoOnly) sel.videoOnly = true;
  if (choice.subtitles?.length)
    sel.subtitles = choice.subtitles.map((t) => ({
      url: t.uri as string,
      ...(t.lang ? { lang: t.lang } : {}),
      ...(t.name ? { name: t.name } : {}),
    }));
  if (choice.subtitleFormat) sel.subtitleFormat = choice.subtitleFormat;
  sel.sabr = sabr;
  return { sel };
}
