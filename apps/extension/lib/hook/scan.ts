// Pure DOM scanners for the isolated content script (plan 005): media elements (incl. open
// shadow roots), links to media files, player configs (D21) and page metadata (R6).

import { qualityKey } from '@downloader-extension/core/classify';
import type { DetectEvent } from './protocol.ts';

type MediaEvent = Extract<DetectEvent, { type: 'media' }>;
type Kind = MediaEvent['kind'];

const KIND_BY_EXT: Record<string, Kind> = {
  m3u8: 'hls',
  mpd: 'dash',
  mp4: 'file',
  m4v: 'file',
  m4a: 'file',
  mov: 'file',
  webm: 'file',
  mkv: 'file',
  flv: 'file',
  mp3: 'file',
  ogg: 'file',
  ogv: 'file',
  oga: 'file',
  opus: 'file',
  wav: 'file',
  aac: 'file',
};

/** Media kind of a URL from its extension (or Smooth's /Manifest), else null. */
export function kindOfUrl(url: string): Kind | null {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return null;
    if (/\.isml?\/manifest$/i.test(u.pathname)) return 'smooth';
    const ext = /\.([a-z0-9]+)$/i.exec(u.pathname)?.[1]?.toLowerCase();
    return (ext && KIND_BY_EXT[ext]) || null;
  } catch {
    return null;
  }
}

const abs = (u: string, base: string) => {
  try {
    return new URL(u, base).href;
  } catch {
    return null;
  }
};

/** Every root to scan: the document and each open shadow root below it (recursively). */
export function roots(doc: Document): (Document | ShadowRoot)[] {
  const out: (Document | ShadowRoot)[] = [doc];
  for (let i = 0; i < out.length; i++) {
    const root = out[i] as Document | ShadowRoot;
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) out.push(el.shadowRoot);
  }
  return out;
}

const groups = new WeakMap<Element, string>();
let nextGroup = 0;
/** A stable id per media element for this page's lifetime. */
const groupOf = (el: Element) => {
  let g = groups.get(el);
  if (!g) {
    g = `el${nextGroup++}`;
    groups.set(el, g);
  }
  return g;
};

/**
 * A feed video's own name (plan 028, Virasty): on a page of several videos the page title names
 * none of them — the post around each does. The post is the largest block that holds this video
 * and no other; its longest line of text is the post's own words (not the author row, the
 * counters or the player's time) — when it reads as a sentence (3+ words, 16+ characters).
 */
export function postTitle(media: Element, root: Document | ShadowRoot): string | undefined {
  // Plan 106: only videos a person can see make a feed (Commons keeps a hidden second player).
  const shown = (v: Element) => !(v instanceof HTMLElement) || v.getClientRects().length > 0;
  // Two players of one file (Commons' preview + its file-history thumbnail) are not a feed.
  const same = (v: Element) =>
    v.getAttribute('data-mwtitle') ||
    (v as HTMLVideoElement).currentSrc ||
    v.querySelector('source')?.getAttribute('src') ||
    v.getAttribute('src') ||
    v;
  const seen = (el: ParentNode) =>
    new Set([...el.querySelectorAll('video')].filter(shown).map(same)).size;
  if (seen(root) < 2) return undefined;
  let post: Element | null =
    media.closest('article, [role="article"]') ?? media.parentElement ?? null;
  while (post?.parentElement && seen(post.parentElement) <= 1) post = post.parentElement;
  if (!(post instanceof HTMLElement) || /^(BODY|HTML)$/.test(post.tagName)) return undefined;
  // A block holding the page's own heading is the page, not one post in a feed.
  if (post.querySelector('h1')) return undefined;
  const text = post.innerText ?? '';
  if (text.length > 4000) return undefined;
  const line = text
    .split(/\n+/)
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .sort((a, b) => b.length - a.length)[0];
  // A post's words read as a sentence; a bare label beside a player ("video.mp4", "Clip 2") is
  // not one, and the page title serves better there.
  if (!line || line.length < 16 || line.split(' ').length < 3) return undefined;
  return line.slice(0, 120);
}

/**
 * The height a <source> says it is (plan 098): MediaWiki's data-height, the "res"/"size"/
 * "label" of resolution-switcher players ("720", "720p"), else nothing.
 */
export function sourceHeight(el: Element): { height: number; width?: number } | undefined {
  const dh = Number(el.getAttribute('data-height'));
  const dw = Number(el.getAttribute('data-width'));
  if (dh >= 100 && dh <= 4320) return dw > 0 ? { height: dh, width: dw } : { height: dh };
  for (const a of ['res', 'size', 'data-res', 'data-quality', 'label', 'title']) {
    const m = /^\s*(\d{3,4})\s*p?\s*$/i.exec(el.getAttribute(a) ?? '');
    const h = m ? Number(m[1]) : 0;
    if (h >= 100 && h <= 4320) return { height: h };
  }
  return undefined;
}

/**
 * One <video> offering the same film in several sizes, each a <source> that says its height:
 * the sizes are qualities of one video, best first — not mirrors, and not a card each.
 */
function sourceQualities(
  media: Element,
  base: string,
): NonNullable<MediaEvent['variants']> | undefined {
  const seen = new Map<number, NonNullable<MediaEvent['variants']>[number]>();
  for (const s of media.querySelectorAll(':scope > source[src]')) {
    const size = sourceHeight(s);
    const url = abs(s.getAttribute('src') ?? '', base);
    if (!size || !url || !/^https?:/.test(url) || kindOfUrl(url) !== 'file') continue;
    // One file per height: the first listed is the one the page prefers.
    if (!seen.has(size.height)) seen.set(size.height, { url, ...size });
  }
  if (seen.size < 2) return undefined;
  return [...seen.values()].sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
}

/** <video>/<audio>/<source> URLs (blob: excluded — MSE is reported by the hook). */
export function scanElements(root: Document | ShadowRoot, base: string): MediaEvent[] {
  const out: MediaEvent[] = [];
  const qualities = new Map<Element, NonNullable<MediaEvent['variants']> | undefined>();
  for (const el of root.querySelectorAll<HTMLMediaElement | HTMLSourceElement>(
    'video, audio, source',
  )) {
    const src = el.getAttribute('src');
    if (!src || src.startsWith('blob:') || src.startsWith('data:')) continue;
    const url = abs(src, base);
    if (!url) continue;
    const media = el instanceof HTMLSourceElement ? el.parentElement : el;
    if (media && !qualities.has(media)) qualities.set(media, sourceQualities(media, base));
    const sizes = media ? qualities.get(media) : undefined;
    // Sources that are sizes of one film stay sources of its one Media (the playing one is then
    // recognised when the network shows it); the best one carries the list of qualities.
    const e: MediaEvent = { type: 'media', url, kind: kindOfUrl(url) ?? 'file', via: 'element' };
    if (media) e.group = groupOf(media);
    if (media instanceof HTMLAudioElement) e.content = 'audio';
    const type = el.getAttribute('type');
    if (type) {
      e.mime = type;
      if (/mpegurl/i.test(type)) e.kind = 'hls';
      if (/dash\+xml/i.test(type)) e.kind = 'dash';
    }
    const poster = media instanceof HTMLVideoElement ? media.getAttribute('poster') : null;
    const p = poster ? abs(poster, base) : null;
    if (p) e.poster = p;
    // MediaWiki names its players by the file (plan 106): "Big_Buck_Bunny_4K.webm".
    const mw = media
      ?.getAttribute('data-mwtitle')
      ?.replace(/\.[a-z0-9]{2,5}$/i, '')
      .replace(/_/g, ' ');
    const title = mw || (media instanceof HTMLVideoElement ? postTitle(media, root) : undefined);
    if (title) e.title = title;
    if (sizes && sizes[0]?.url === url) {
      e.variants = sizes;
      if (sizes[0].width && sizes[0].height) {
        e.width = sizes[0].width;
        e.height = sizes[0].height;
      }
    }
    out.push(e);
  }
  return out;
}

/** <track> subtitle/caption files of media elements (plan 060), each listed on its own. */
export function scanTracks(root: Document | ShadowRoot, base: string): MediaEvent[] {
  const out: MediaEvent[] = [];
  for (const t of root.querySelectorAll<HTMLTrackElement>('video track[src], audio track[src]')) {
    const kind = (t.getAttribute('kind') ?? 'subtitles').toLowerCase();
    if (kind !== 'subtitles' && kind !== 'captions') continue;
    const url = abs(t.getAttribute('src') ?? '', base);
    if (!url || !/^https?:/.test(url)) continue;
    const lang = t.getAttribute('srclang')?.trim();
    const label = t.getAttribute('label')?.trim();
    const e: MediaEvent = { type: 'media', url, kind: 'file', via: 'element', content: 'subtitle' };
    const title = [label, lang && label !== lang ? `(${lang})` : undefined]
      .filter(Boolean)
      .join(' ');
    if (title) e.title = `Subtitles · ${title}`;
    e.mime = /\.srt(?:$|[?#])/i.test(url) ? 'application/x-subrip' : 'text/vtt';
    out.push(e);
  }
  return out;
}

/** <a href> pointing at a media file or manifest (D1 files the page never loads). */

/**
 * Plan 111: file URLs that differ only by the quality in their path are one video's qualities
 * (Namasha `…/<id>-144p/…` … `-720p`): one event for the best, the rest as its variants. Other
 * URLs pass through as their own events.
 */
export function qualityEvents(urls: string[], via: MediaEvent['via']): MediaEvent[] {
  const out: MediaEvent[] = [];
  const byQuality = new Map<string, { url: string; height: number; kind: Kind }[]>();
  for (const url of urls) {
    const kind = kindOfUrl(url);
    if (!kind) continue;
    const q = kind === 'file' ? qualityKey(url) : undefined;
    if (!q) {
      out.push({ type: 'media', url, kind, via });
      continue;
    }
    const list = byQuality.get(q.key) ?? [];
    if (!list.some((x) => x.url === url)) list.push({ url, height: q.height, kind });
    byQuality.set(q.key, list);
  }
  for (const [key, list] of byQuality) {
    list.sort((a, b) => b.height - a.height);
    const best = list[0] as (typeof list)[number];
    const e: MediaEvent = { type: 'media', url: best.url, kind: best.kind, via };
    if (list.length > 1) {
      e.group = `links:${key}`;
      e.variants = list.map((x) => ({ url: x.url, height: x.height }));
    }
    out.push(e);
  }
  return out;
}

export function scanLinks(root: Document | ShadowRoot, base: string): MediaEvent[] {
  const urls: string[] = [];
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const url = abs(a.getAttribute('href') ?? '', base);
    if (url) urls.push(url);
  }
  return qualityEvents(urls, 'dom');
}

const URL_RE =
  /https?:(?:\\?\/){2}(?:[^\s"'<>\\]|\\\/)+?\.(?:m3u8|mpd|mp4|m4v|webm|mkv|mov|flv|mp3|m4a|ogg)(?:\?(?:[^\s"'<>\\]|\\\/)*)?(?=["'\\\s<>,)]|$)/gi;

/**
 * Media URLs inside free text (inline scripts, JSON, data-* configs). JSON written with escaped
 * slashes (`https:\/\/cdn\/a\/b.mp4` — PHP's default) is read along its whole path.
 */
export function urlsInText(text: string): string[] {
  // JSON inside a JSON string writes "&" as \u0026 (ted.com): read to its end, the address
  // would stop at the backslash and name the same stream a second, shorter way (plan 098).
  const plain = text.includes('\\u00')
    ? text.replace(/\\u00(26|2f|3d|3f|3a|2d|25)/gi, (_, h: string) =>
        String.fromCharCode(Number.parseInt(h, 16)),
      )
    : text;
  return [...new Set([...plain.matchAll(URL_RE)].map((m) => m[0].replaceAll('\\/', '/')))];
}

/** Player configs and structured data (D21): media you can find without pressing play. */
/**
 * A site's own interface clips named in its scripts, never anyone's post (plan 102): X's
 * Grok/promo/in-app animations live on abs.twimg.com and pbs.twimg.com/static.
 */
const APP_ASSETS = /^https:\/\/(abs\.twimg\.com\/|pbs\.twimg\.com\/static\/)/;

export function scanConfigs(doc: Document, base: string): MediaEvent[] {
  const urls = new Set<string>();
  for (const m of doc.querySelectorAll<HTMLMetaElement>(
    'meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[name="twitter:player:stream"]',
  )) {
    const u = abs(m.content, base);
    if (u) urls.add(u);
  }
  for (const s of doc.querySelectorAll<HTMLScriptElement>('script:not([src])')) {
    for (const u of urlsInText(s.textContent ?? '')) urls.add(u);
  }
  for (const el of doc.querySelectorAll(
    '[data-setup], [data-plyr-config], [data-config], [data-video], [data-src]',
  )) {
    for (const attr of [
      'data-setup',
      'data-plyr-config',
      'data-config',
      'data-video',
      'data-src',
    ]) {
      const v = el.getAttribute(attr);
      if (!v) continue;
      for (const u of urlsInText(v)) urls.add(u);
      const direct = abs(v, base);
      if (direct && kindOfUrl(direct) && !v.trim().startsWith('{')) urls.add(direct);
    }
  }
  const out = qualityEvents(
    [...urls].filter((u) => !APP_ASSETS.test(u)),
    'config',
  );
  // Plan 063: a page that names its video itself (og:video with its type, JSON-LD
  // VideoObject.contentUrl) is believed even when the URL has no file extension (/stream/123).
  for (const n of namedVideos(doc, base)) {
    if (out.some((e) => e.url === n.url)) continue;
    const e: MediaEvent = { type: 'media', url: n.url, kind: n.kind, via: 'config' };
    if (n.mime) e.mime = n.mime;
    if (n.title) e.title = n.title;
    if (n.poster) e.poster = n.poster;
    out.push(e);
  }
  return out;
}

const KIND_BY_MIME = (mime: string): Kind | null =>
  /mpegurl/i.test(mime)
    ? 'hls'
    : /dash\+xml/i.test(mime)
      ? 'dash'
      : /^(video|audio)\//i.test(mime)
        ? 'file'
        : null;

/** Videos the page names in its metadata, whatever their URL looks like. */
export function namedVideos(
  doc: Document,
  base: string,
): { url: string; kind: Kind; mime?: string; title?: string; poster?: string }[] {
  const out: { url: string; kind: Kind; mime?: string; title?: string; poster?: string }[] = [];
  const meta = (sel: string) => doc.querySelector<HTMLMetaElement>(sel)?.content?.trim();
  const og =
    meta('meta[property="og:video:secure_url"]') ??
    meta('meta[property="og:video:url"]') ??
    meta('meta[property="og:video"]');
  const ogType = meta('meta[property="og:video:type"]') ?? '';
  const ogUrl = og ? abs(og, base) : null;
  // text/html og:video is an embeddable player page, not a file.
  if (ogUrl && /^https?:/.test(ogUrl) && !/html/i.test(ogType)) {
    const kind = kindOfUrl(ogUrl) ?? KIND_BY_MIME(ogType);
    if (kind) out.push({ url: ogUrl, kind, ...(ogType ? { mime: ogType } : {}) });
  }
  for (const s of doc.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]')) {
    let data: unknown;
    try {
      data = JSON.parse(s.textContent ?? '');
    } catch {
      continue;
    }
    const visit = (node: unknown, depth: number): void => {
      if (!node || typeof node !== 'object' || depth > 6) return;
      if (Array.isArray(node)) {
        for (const x of node) visit(x, depth + 1);
        return;
      }
      const o = node as Record<string, unknown>;
      const type = ([] as unknown[]).concat(o['@type'] ?? []);
      if (type.includes('VideoObject') && typeof o.contentUrl === 'string') {
        const url = abs(o.contentUrl, base);
        const mime = typeof o.encodingFormat === 'string' ? o.encodingFormat : '';
        const kind = url ? (kindOfUrl(url) ?? KIND_BY_MIME(mime) ?? 'file') : null;
        if (url && kind && /^https?:/.test(url)) {
          const thumb = ([] as unknown[]).concat(o.thumbnailUrl ?? [])[0];
          out.push({
            url,
            kind,
            ...(mime ? { mime } : {}),
            ...(typeof o.name === 'string' ? { title: o.name } : {}),
            ...(typeof thumb === 'string' ? { poster: thumb } : {}),
          });
        }
      }
      for (const v of Object.values(o)) visit(v, depth + 1);
    };
    visit(data, 0);
  }
  return out;
}

/** Images worth listing (plan 059): a short side of at least this many pixels; GIFs smaller. */
export const IMAGE_MIN_SIDE = 400;
export const GIF_MIN_SIDE = 150;

/** The largest candidate in a srcset: by its `w` descriptor, else `x`, else the last one. */
export function largestInSrcset(
  srcset: string,
  base: string,
): { url: string; w?: number; x?: number } | null {
  let best: { url: string; w?: number; x?: number; score: number } | null = null;
  // Candidates are comma-separated, but URLs may contain commas: split on ", " or ",<space?>"
  // only after a descriptor or a URL end.
  for (const part of srcset.split(/,\s+(?=\S)/)) {
    const [raw, desc] = part.trim().split(/\s+/, 2) as [string, string | undefined];
    const url = raw ? abs(raw.replace(/,$/, ''), base) : null;
    if (!url || url.startsWith('data:')) continue;
    const w = desc?.endsWith('w') ? Number.parseFloat(desc) : undefined;
    const x = desc?.endsWith('x') ? Number.parseFloat(desc) : undefined;
    const score = w ?? (x ?? 1) * 10_000;
    if (!best || score >= best.score)
      best = { url, score, ...(w ? { w } : {}), ...(x ? { x } : {}) };
  }
  if (!best) return null;
  const { score: _, ...out } = best;
  return out;
}

const isGif = (url: string) => /\.gif(?:$|[?#])/i.test(url);
const imageExt = (url: string) =>
  /\.(jpe?g|png|gif|webp|avif|bmp|heic)(?:$|[?#])/i.exec(url)?.[1]?.toLowerCase();

/**
 * Large images on the page (plan 059), each at its biggest offered size: <img> (src, srcset,
 * <picture> sources) and the page's og:image. Icons, avatars and sprites fall under the size
 * floor; SVG and data: images are skipped. Images whose size isn't known yet (not loaded) wait
 * for the next scan.
 */
export function scanImages(root: Document | ShadowRoot, base: string): MediaEvent[] {
  const out = new Map<string, MediaEvent>();
  for (const img of root.querySelectorAll<HTMLImageElement>('img')) {
    let url = abs(img.currentSrc || img.getAttribute('src') || '', base);
    let width = img.naturalWidth || Number(img.getAttribute('width')) || 0;
    let height = img.naturalHeight || Number(img.getAttribute('height')) || 0;
    const sets = [
      img.getAttribute('srcset'),
      ...[
        ...(img.parentElement instanceof HTMLPictureElement
          ? img.parentElement.querySelectorAll('source')
          : []),
      ].map((s) => s.getAttribute('srcset')),
    ].filter((x): x is string => !!x);
    for (const set of sets) {
      const big = largestInSrcset(set, base);
      if (!big) continue;
      // A wider candidate than the one shown: scale the known size up to it.
      if (big.w && width && big.w > width) {
        height = Math.round((height * big.w) / width);
        width = big.w;
        url = big.url;
      } else if (big.x && big.x > 1 && width && url !== big.url) {
        const dpr = window.devicePixelRatio || 1;
        width = Math.round((width / dpr) * big.x);
        height = Math.round((height / dpr) * big.x);
        url = big.url;
      }
    }
    if (!url || !/^https?:/.test(url) || /\.svg(?:$|[?#])/i.test(url)) continue;
    // Plan 109: a Flickr grid shows 240–640 px copies; `_b` is the same photo, 1024 px long side.
    const flickr =
      /^(https:\/\/live\.staticflickr\.com\/\d+\/\d+_[0-9a-f]+)(?:_[mnwzc])?\.jpg$/.exec(url);
    if (flickr && width && height) {
      const k = 1024 / Math.max(width, height);
      url = `${flickr[1]}_b.jpg`;
      width = Math.round(width * k);
      height = Math.round(height * k);
    }
    if (!width || !height) continue;
    // Plan 110: a MediaWiki thumbnail (`/thumb/a/ab/Cat.jpg/250px-Cat.jpg`) of a content picture
    // (150 px+ shown, not an icon) is listed as its original upload, size unknown until fetched.
    const wiki =
      /^(https:\/\/(?:upload|thumb)\.wikimedia\.org\/[^?#]*?)\/thumb(\/[0-9a-f]\/[0-9a-f]{2}\/([^/]+\.(?:jpe?g|png|gif|webp|tiff?)))\/[^/]+$/i.exec(
        url,
      );
    if (wiki && Math.min(width, height) >= 150) {
      const e: MediaEvent = {
        type: 'media',
        url: `${wiki[1]?.replace('//thumb.', '//upload.')}${wiki[2]}`,
        kind: 'file',
        via: 'dom',
        content: 'image',
      };
      const ext = imageExt(e.url);
      if (ext) e.mime = `image/${ext === 'jpg' ? 'jpeg' : ext}`;
      const alt = img.getAttribute('alt')?.trim();
      e.title = (
        alt ||
        decodeURIComponent(wiki[3] ?? '')
          .replace(/\.[a-z]+$/i, '')
          .replace(/_/g, ' ')
      ).slice(0, 200);
      if (!out.has(e.url)) out.set(e.url, e);
      continue;
    }
    const short = Math.min(width, height);
    if (short < (isGif(url) ? GIF_MIN_SIDE : IMAGE_MIN_SIDE)) continue;
    const e: MediaEvent = {
      type: 'media',
      url,
      kind: 'file',
      via: 'dom',
      content: 'image',
      width,
      height,
    };
    const ext = imageExt(url);
    if (ext) e.mime = `image/${ext === 'jpg' ? 'jpeg' : ext}`;
    const alt = img.getAttribute('alt')?.trim();
    if (alt) e.title = alt.slice(0, 200);
    if (!out.has(url)) out.set(url, e);
  }
  // Plan 109: galleries that paint photos as an inline background (Flickr's grid) — as large on
  // screen as a listed <img> would have to be.
  for (const el of root.querySelectorAll<HTMLElement>('[style*="background-image"]')) {
    const m = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(el.style.backgroundImage);
    let url = m?.[1] ? abs(m[1], base) : null;
    if (!url || !/^https?:/.test(url) || /\.svg(?:$|[?#])/i.test(url) || out.has(url)) continue;
    const box = el.getBoundingClientRect();
    let width = Math.round(box.width);
    let height = Math.round(box.height);
    const flickr =
      /^(https:\/\/live\.staticflickr\.com\/\d+\/\d+_[0-9a-f]+)(?:_[mnwzc])?\.jpg$/.exec(url);
    if (flickr && width && height) {
      const k = 1024 / Math.max(width, height);
      url = `${flickr[1]}_b.jpg`;
      width = Math.round(width * k);
      height = Math.round(height * k);
    }
    if (!width || !height || Math.min(width, height) < IMAGE_MIN_SIDE) continue;
    const e: MediaEvent = {
      type: 'media',
      url,
      kind: 'file',
      via: 'dom',
      content: 'image',
      width,
      height,
    };
    const ext = imageExt(url);
    if (ext) e.mime = `image/${ext === 'jpg' ? 'jpeg' : ext}`;
    const label = (el.getAttribute('aria-label') ?? el.getAttribute('title'))?.trim();
    if (label) e.title = label.slice(0, 200);
    if (!out.has(url)) out.set(url, e);
  }
  if (root instanceof Document) {
    const og = root.querySelector<HTMLMetaElement>(
      'meta[property="og:image"], meta[property="og:image:url"], meta[property="og:image:secure_url"]',
    );
    const url = og?.content ? abs(og.content, base) : null;
    if (url && /^https?:/.test(url) && !out.has(url) && !/\.svg(?:$|[?#])/i.test(url)) {
      const w = Number(
        root.querySelector<HTMLMetaElement>('meta[property="og:image:width"]')?.content,
      );
      const h = Number(
        root.querySelector<HTMLMetaElement>('meta[property="og:image:height"]')?.content,
      );
      // A share image the page names itself: listed unless it says it is small.
      if (!(w && h && Math.min(w, h) < IMAGE_MIN_SIDE)) {
        const e: MediaEvent = { type: 'media', url, kind: 'file', via: 'config', content: 'image' };
        if (w && h) {
          e.width = w;
          e.height = h;
        }
        const ext = imageExt(url);
        if (ext) e.mime = `image/${ext === 'jpg' ? 'jpeg' : ext}`;
        out.set(url, e);
      }
    }
  }
  return [...out.values()];
}

/** Title, description, author, canonical URL and thumbnail for the library (R6). */
export function pageMeta(doc: Document, base: string): Extract<DetectEvent, { type: 'page' }> {
  const meta = (sel: string) =>
    doc.querySelector<HTMLMetaElement>(sel)?.content?.trim() || undefined;
  let ld: Record<string, unknown> | undefined;
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const j = JSON.parse(s.textContent ?? '');
      const items = Array.isArray(j) ? j : [j];
      ld = items.find((x) => x?.['@type'] === 'VideoObject') ?? ld;
    } catch {}
  }
  const ldAuthor = ld?.author as { name?: string } | string | undefined;
  const thumb =
    meta('meta[property="og:image"]') ?? (ld?.thumbnailUrl as string | string[] | undefined);
  const canonical =
    doc.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ??
    meta('meta[property="og:url"]');
  const e: Extract<DetectEvent, { type: 'page' }> = { type: 'page' };
  // A title that is only the site's name ("AnimeHeaven.Me", og:title "Gate AnimeHeaven.Me")
  // loses to the page's one longer heading, which names the episode.
  const h1s = [...doc.querySelectorAll('h1')]
    .map((h) => (h.textContent ?? '').trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  const best =
    meta('meta[property="og:title"]') ??
    (ld?.name as string | undefined) ??
    (doc.title.trim() || undefined);
  const h1 = h1s.length === 1 ? h1s[0] : undefined;
  const generic =
    !!best && best.length <= 30 && !!h1 && h1.length > best.length && !best.includes(h1);
  const title = generic ? h1 : (best ?? h1);
  const description = meta('meta[property="og:description"]') ?? meta('meta[name="description"]');
  const author =
    meta('meta[name="author"]') ?? (typeof ldAuthor === 'string' ? ldAuthor : ldAuthor?.name);
  const thumbnail = Array.isArray(thumb) ? thumb[0] : thumb;
  if (title) e.title = title;
  if (description) e.description = description;
  if (author) e.author = author;
  if (canonical) e.canonical = abs(canonical, base) ?? canonical;
  if (thumbnail) e.thumbnail = abs(thumbnail, base) ?? thumbnail;
  return e;
}
