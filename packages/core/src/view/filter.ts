// Detection filters (plan 057, owner msg 023/024): what the popup lists, by type, extension,
// size and host. Detection keeps everything above the noise floor; filters only hide, and
// what they hide is counted so the popup can show it again.
import type { Media } from '../detect/model.ts';
import type { Settings } from '../settings.ts';

export type ContentType = NonNullable<Media['content']>;
export const CONTENT_TYPES: ContentType[] = ['video', 'audio', 'image', 'subtitle'];

/**
 * Hosts that serve ads and ad measurement (VAST/VPAID creatives, pre-rolls). Matched as a host
 * suffix: `doubleclick.net` also hides `pubads.g.doubleclick.net`. Editable in Settings.
 */
export const AD_HOSTS: string[] = [
  'doubleclick.net',
  // DoubleClick's creative CDN: the pre-roll's own video file (plan 100, seen on ted.com).
  '2mdn.net',
  // Google's ad video redirector (pre-rolls on ted.com, plan 100).
  'redirector.gvt1.com',
  'googlesyndication.com',
  'googleadservices.com',
  'imasdk.googleapis.com',
  'googletagservices.com',
  'adnxs.com',
  'adsrvr.org',
  'amazon-adsystem.com',
  'moatads.com',
  'criteo.com',
  'criteo.net',
  'taboola.com',
  'outbrain.com',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'spotxchange.com',
  'spotx.tv',
  'springserve.com',
  'teads.tv',
  'innovid.com',
  'serving-sys.com',
  'adform.net',
  'smartadserver.com',
  'yieldmo.com',
  'vidoomy.com',
  'aniview.com',
  'adsafeprotected.com',
  'doubleverify.com',
  'adition.com',
  'adtelligent.com',
  'yandex.ru/ads',
  'an.yandex.ru',
  'ads.yahoo.com',
  'advertising.com',
  'tremorhub.com',
  'lijit.com',
  'sharethrough.com',
  'yektanet.com',
  'tapsell.ir',
  'mediaad.org',
  // Aparat's own pre-roll ads (plan 028).
  'ads.cdn.asset.aparat.com',
  // Site decoration, not content (plan 078): TikTok's login pop-up plays a background video.
  'ttwstatic.com',
];

/** What filters to apply: the saved rules, possibly changed for this view (popup chips). */
export interface FilterRules {
  /** Files with a known size below this are hidden (KB, 0 = none). */
  minSizeKb: number;
  hideTypes: ContentType[];
  /** Extensions hidden, lowercased, without the dot ("m3u8", "webm"). */
  hideExts: string[];
  /** The user's own hidden hosts (suffix match). */
  hideHosts: string[];
  /** Hide the ad host list. */
  adHosts: boolean;
  adHostList: string[];
}

export type HideReason = 'size' | 'type' | 'extension' | 'host' | 'ad' | 'elsewhere' | 'earlier';

export interface FilterResult {
  shown: Media[];
  hidden: { media: Media; reason: HideReason }[];
}

export const rulesFrom = (s: Settings, host?: string): FilterRules | undefined => {
  const bare = host?.replace(/^www\./, '');
  const site = bare ? (s.sites[bare] ?? s.sites[host ?? '']) : undefined;
  if (site?.filters === 'off') return undefined;
  const d = s.detection;
  return {
    minSizeKb: d.minSizeKb,
    hideTypes: d.hideTypes as ContentType[],
    hideExts: d.hideExts,
    hideHosts: d.hideHosts,
    adHosts: d.adHosts,
    adHostList: d.adHostList,
  };
};

const AUDIO_CONTAINERS = new Set(['m4a', 'mp3', 'wav', 'aac']);
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'heic']);
const AUDIO_EXTS = new Set(['mp3', 'm4a', 'wav', 'aac', 'oga', 'opus', 'flac', 'weba']);
const SUB_EXTS = new Set(['vtt', 'srt', 'ttml', 'dfxp', 'ass', 'ssa']);

const pathExt = (url: string): string => {
  try {
    const p = new URL(url).pathname;
    const name = p.slice(p.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  } catch {
    return '';
  }
};

/** The kind of content a Media is: its own label when it has one, else from type/extension. */
export function contentTypeOf(m: Media): ContentType {
  if (m.content) return m.content;
  const src = m.sources[0];
  const mime = src?.mime ?? '';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('text/vtt') || mime === 'application/x-subrip') return 'subtitle';
  // "audio/mpegurl" is a playlist's type on many servers, not a sound file's (plan 099).
  if (mime.startsWith('audio/') && !/mpegurl/i.test(mime)) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  const ext = src ? pathExt(src.url) : '';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (SUB_EXTS.has(ext)) return 'subtitle';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (src?.container && AUDIO_CONTAINERS.has(src.container)) return 'audio';
  if (m.kind !== 'file') {
    // A stream with only audio renditions/tracks and no picture is audio (radio, podcasts).
    const anyPicture = m.renditions.some(
      (r) => r.width || r.height || r.codecs?.match(/avc|hev|hvc|vp|av01/),
    );
    if (m.renditions.length && !anyPicture && m.renditions.every((r) => r.codecs)) return 'audio';
  }
  return 'video';
}

/** The extension a Media is filtered by: m3u8/mpd/ism for streams, else the file's own. */
export function extensionOfMedia(m: Media): string {
  if (m.kind === 'hls') return 'm3u8';
  if (m.kind === 'dash') return 'mpd';
  if (m.kind === 'smooth') return 'ism';
  const src = m.sources[0];
  return (src ? pathExt(src.url) : '') || src?.container || '';
}

/** Host of the primary source (lowercased), or undefined for data:/blob: sources. */
export function hostOfMedia(m: Media): string | undefined {
  const url = m.sources[0]?.url;
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol.startsWith('http') ? u.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/** Bytes a Media is known to have: a single file's size; streams have none. */
export function sizeOfMedia(m: Media): number | undefined {
  if (m.kind !== 'file') return undefined;
  return m.sources[0]?.size;
}

/** Whether `host` (or `host/path` for path rules) falls under `rule`, as a suffix. */
export function hostMatches(host: string, rule: string, url = ''): boolean {
  const r = rule
    .trim()
    .toLowerCase()
    .replace(/^\*?\./, '');
  if (!r) return false;
  const slash = r.indexOf('/');
  if (slash > 0) {
    const [h, p] = [r.slice(0, slash), r.slice(slash)];
    let path = '';
    try {
      path = new URL(url).pathname;
    } catch {}
    return (host === h || host.endsWith(`.${h}`)) && path.startsWith(p);
  }
  return host === r || host.endsWith(`.${r}`);
}

/** Why a Media is hidden by these rules, or undefined when it shows. */
export function hideReason(m: Media, rules: FilterRules): HideReason | undefined {
  const host = hostOfMedia(m);
  const url = m.sources[0]?.url ?? '';
  // Plan 078: the site said what the page's own video is; this is something else on it.
  if (m.offPage) return 'elsewhere';
  // Plan 063: left over from the page before an in-app move.
  if (m.earlier) return 'earlier';
  // Hosts first: an ad is called an ad even when it is also small.
  if (host && rules.adHosts && rules.adHostList.some((r) => hostMatches(host, r, url))) return 'ad';
  if (host && rules.hideHosts.some((r) => hostMatches(host, r, url))) return 'host';
  if (rules.hideTypes.includes(contentTypeOf(m))) return 'type';
  const ext = extensionOfMedia(m);
  if (ext && rules.hideExts.map((e) => e.replace(/^\./, '').toLowerCase()).includes(ext))
    return 'extension';
  // The size floor is for media noise (beeps, previews): pictures and subtitles are small.
  const kind = contentTypeOf(m);
  // Plan 102: what the site names as the page's content is never "too small" (a 10 s pin).
  const size = kind === 'image' || kind === 'subtitle' || m.claimed ? undefined : sizeOfMedia(m);
  if (size !== undefined && rules.minSizeKb > 0 && size < rules.minSizeKb * 1024) return 'size';
  return undefined;
}

/** Splits a page's media into what shows and what the rules hide (with why). */
export function filterMedia(list: Media[], rules: FilterRules | undefined): FilterResult {
  if (!rules) return { shown: list, hidden: [] };
  const out: FilterResult = { shown: [], hidden: [] };
  for (const m of list) {
    const reason = hideReason(m, rules);
    if (reason) out.hidden.push({ media: m, reason });
    else out.shown.push(m);
  }
  return out;
}

/** Counts per content type across a list (popup chips). */
export function countTypes(list: Media[]): Record<ContentType, number> {
  const n = { video: 0, audio: 0, image: 0, subtitle: 0 };
  for (const m of list) n[contentTypeOf(m)]++;
  return n;
}
