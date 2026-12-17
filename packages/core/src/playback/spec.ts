// What the extension's own player needs to play a detected Media (plan 125). Pure, so it is
// unit-tested and the player window only ever renders a resolved spec.
import type { Media, SourceHeaders } from '../detect/model.ts';
import { shortSide } from '../detect/model.ts';
import { contentTypeOf } from '../view/filter.ts';

/** How the player feeds the <video>: a plain file, or a manifest a library handles. */
export type PlayKind = 'file' | 'hls' | 'dash';

export interface PlayQuality {
  id: string;
  /** "1080p", or "Original" for a single file. */
  label: string;
  /** Its own address (a file's own quality) — absent when the manifest carries every quality. */
  url?: string;
  height?: number;
}

export interface PlaySpec {
  id: string;
  title: string;
  poster?: string;
  /** seconds */
  duration?: number;
  live: boolean;
  kind?: PlayKind;
  /** The address the player loads: the file, or the manifest. */
  url?: string;
  /** The page's Referer/Origin, replayed for the player's own requests. */
  headers: SourceHeaders;
  /** The qualities offered; `start` is the one picked before opening. */
  qualities: PlayQuality[];
  start?: string;
  /** The tab the video was found in (for «Download» from the player; that tab may be gone). */
  tabId?: number;
  /** Set when this Media cannot play here, in the person's words. */
  blocked?: string;
}

const PLAYABLE: readonly string[] = ['file', 'hls', 'dash'];

/**
 * The spec for `media`, starting at `renditionId` when it is a file quality (a manifest's
 * qualities are chosen by hls.js/dash.js inside the player).
 */
export function specFor(media: Media, renditionId?: string): PlaySpec {
  const primary = media.sources[0];
  const title = media.title ?? 'Video';
  const base: PlaySpec = {
    id: media.id,
    title,
    ...(media.thumbnail ? { poster: media.thumbnail } : {}),
    ...(media.duration !== undefined ? { duration: media.duration } : {}),
    live: !!media.live,
    headers: { ...(primary?.headers ?? {}) },
    qualities: [],
  };
  if (media.drm) return { ...base, blocked: 'Protected (DRM): it only plays on the site itself.' };
  if (!primary) return { ...base, blocked: 'Nothing to play: no address was found.' };
  // A picture or a subtitle file is not a video.
  if (contentTypeOf(media) !== 'video' && media.kind === 'file')
    return { ...base, blocked: 'This is not a video.' };
  if (!PLAYABLE.includes(media.kind))
    return {
      ...base,
      blocked:
        media.kind === 'mse'
          ? 'This player only streams inside the page: download it instead.'
          : 'This kind of video cannot play here yet: download it instead.',
    };
  const kind = media.kind as PlayKind;
  // A file offered in several qualities is several addresses; a manifest is one.
  const files = media.renditions.filter((r) => r.uri && r.id.startsWith('file:'));
  if (kind === 'file' && files.length > 1) {
    const qualities: PlayQuality[] = files.map((r) => {
      const h = shortSide(r);
      return {
        id: r.id,
        label: h ? `${h}p` : 'Video',
        url: r.uri as string,
        ...(h ? { height: h } : {}),
      };
    });
    const chosen = renditionId && files.some((r) => r.id === renditionId) ? renditionId : undefined;
    // `url` is what plays: the quality picked, else the first one.
    const first = chosen ? files.find((r) => r.id === chosen) : files[0];
    return {
      ...base,
      kind,
      url: (first?.uri ?? primary.url) as string,
      qualities,
      ...(chosen ? { start: chosen } : {}),
    };
  }
  const qualities: PlayQuality[] = media.renditions.flatMap((r) => {
    const h = shortSide(r);
    return h ? [{ id: r.id, label: `${h}p`, height: h }] : [];
  });
  const start =
    renditionId && qualities.some((q) => q.id === renditionId) ? renditionId : undefined;
  return {
    ...base,
    kind,
    url: primary.url,
    qualities: kind === 'file' ? [{ id: primary.id, label: 'Original' }] : qualities,
    ...(start ? { start } : {}),
  };
}
