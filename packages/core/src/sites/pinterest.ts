// Pinterest (plan 062, owner msg 023/024). A pin page carries its pin in the JSON it ships
// (logged out too): the older `__PWS_INITIAL_PROPS__`/`__PWS_DATA__` Redux state
// (`pins[<id>]` with `images.orig`, `videos.video_list`, `story_pin_data`), or relay responses
// (`v3GetPinQuery` with `imageSpec_orig`, `videos.videoList`, `storyPinData`). The pin object
// is found by its id — the page also carries related pins, and a text search would take a
// neighbour's (the Instagram lesson, learnings/005).

export interface PinterestVideo {
  url: string;
  kind: 'hls' | 'file';
  width?: number;
  height?: number;
  duration?: number;
}

export interface PinterestImage {
  url: string;
  width?: number;
  height?: number;
}

export interface PinterestPin {
  id: string;
  title?: string;
  /** Best first: an MP4 when there is one, then HLS. */
  videos: PinterestVideo[];
  /** The pin's picture(s) at their original size (story pins can have several pages). */
  images: PinterestImage[];
  thumbnail?: string;
}

/** The pin id of a Pinterest pin URL (any country domain, pin.it short links excluded). */
export function pinterestPinId(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (!/(^|\.)pinterest\.[a-z.]+$/.test(u.hostname)) return undefined;
    return /^\/pin\/(?:[\w-]*--)?(\d+)/.exec(u.pathname)?.[1];
  } catch {
    return undefined;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** A pin object carries pictures (`images`, `images_orig`, `imageSpec_*`) or videos. */
const hasMedia = (o: Obj) =>
  !!(o.videos || o.story_pin_data || o.storyPinData || o.images) ||
  Object.keys(o).some((k) => /^(images|imageSpec)_/.test(k) && isObj(o[k]));

/** Every pin object with this id (or relay entityId) that has pictures or videos. */
function findPins(node: unknown, id: string, out: Obj[] = [], depth = 0): Obj[] {
  if (!node || typeof node !== 'object' || depth > 60) return out;
  if (isObj(node)) {
    // Relay nodes carry `id` as a global id (base64 "Pin:…") beside `entityId`: either may match.
    const ids = [node.entityId, node.id].map((v) => (typeof v === 'number' ? String(v) : str(v)));
    if (ids.includes(id) && hasMedia(node)) out.push(node);
  }
  for (const v of Array.isArray(node) ? node : Object.values(node as Obj))
    findPins(v, id, out, depth + 1);
  return out;
}

/**
 * The pin object. A page can carry the pin twice — a light copy with only its pictures beside
 * the full one (plan 102, a real video pin) — so a copy with videos wins.
 */
function findPin(node: unknown, id: string): Obj | undefined {
  const all = findPins(node, id);
  return all.find((o) => o.videos || o.story_pin_data || o.storyPinData) ?? all[0];
}

/** Every rendition in a video_list / videoList: MP4s by size, HLS kept as the stream. */
function videosOf(list: unknown): PinterestVideo[] {
  if (!isObj(list)) return [];
  const out: PinterestVideo[] = [];
  for (const v of Object.values(list)) {
    if (!isObj(v)) continue;
    const url = str(v.url);
    if (!url || !/^https?:/.test(url)) continue;
    const kind = /\.m3u8(\?|$)/i.test(url) ? 'hls' : /\.mp4(\?|$)/i.test(url) ? 'file' : undefined;
    if (!kind) continue;
    const width = num(v.width);
    const height = num(v.height);
    const duration = num(v.duration);
    out.push({
      url,
      kind,
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      ...(duration ? { duration: duration > 1000 ? duration / 1000 : duration } : {}),
    });
  }
  const side = (x: PinterestVideo) => Math.min(x.width ?? 0, x.height ?? 0);
  return out.sort((a, b) => (a.kind !== b.kind ? (a.kind === 'file' ? -1 : 1) : side(b) - side(a)));
}

/** The biggest picture in an `images` map (orig, 736x, …) or an imageSpec. */
function imageOf(node: unknown): PinterestImage | undefined {
  if (!isObj(node)) return undefined;
  if (str(node.url)) {
    const w = num(node.width);
    const h = num(node.height);
    return {
      url: str(node.url) as string,
      ...(w ? { width: w } : {}),
      ...(h ? { height: h } : {}),
    };
  }
  let best: PinterestImage | undefined;
  for (const v of Object.values(node)) {
    const img = imageOf(v);
    if (
      img &&
      (!best || (img.width ?? 0) * (img.height ?? 0) > (best.width ?? 0) * (best.height ?? 0))
    )
      best = img;
  }
  return best;
}

/** An SEO title, unless it is Pinterest's filler "Pin on <board>" (plan 102). */
const seo = (v: unknown) => {
  const t = str(v);
  return t && !/^Pin on /i.test(t) ? t : undefined;
};

/** A pin's name: its title, else its grid/SEO title, else the start of its description. */
function pinTitle(pin: Obj): string | undefined {
  return (
    str(pin.title) ??
    str(pin.grid_title) ??
    str(pin.gridTitle) ??
    seo(pin.seo_title) ??
    seo(pin.seoTitle) ??
    str(pin.description)?.slice(0, 120) ??
    str(pin.closeup_unified_description)?.slice(0, 120) ??
    str(pin.seoAltText)
  );
}

/** Story/idea pins: each page's video or picture. */
function storyBlocks(pin: Obj): { videos: PinterestVideo[]; images: PinterestImage[] } {
  const story = (pin.story_pin_data ?? pin.storyPinData) as Obj | undefined;
  const videos: PinterestVideo[] = [];
  const images: PinterestImage[] = [];
  const pages = (story?.pages ?? story?.pagesPreview) as unknown[] | undefined;
  for (const page of Array.isArray(pages) ? pages : []) {
    const blocks = (isObj(page) ? page.blocks : undefined) as unknown[] | undefined;
    for (const b of Array.isArray(blocks) ? blocks : []) {
      if (!isObj(b)) continue;
      const video = b.video as Obj | undefined;
      const vs = videosOf(video?.video_list ?? video?.videoList);
      if (vs[0]) videos.push(vs[0]);
      else {
        const img = imageOf((b.image as Obj | undefined)?.images ?? b.image);
        if (img) images.push(img);
      }
    }
  }
  return { videos, images };
}

/**
 * Top-level JSON objects inside a script's text: a JSON script is one; a JS call like
 * `window.__PWS_RELAY_REGISTER__("key", {…})` holds one as an argument. Braces inside strings
 * are skipped; what doesn't parse is ignored.
 */
export function jsonObjectsIn(text: string): unknown[] {
  const out: unknown[] = [];
  let depth = 0;
  let start = -1;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || (depth === 0 && (c === "'" || c === '`'))) quote = c;
    else if (c === '{') {
      if (depth++ === 0) start = i;
    } else if (c === '}' && depth > 0 && --depth === 0) {
      try {
        out.push(JSON.parse(text.slice(start, i + 1)));
      } catch {}
    }
  }
  return out;
}

/** Reads the pin with this id from a pin page's HTML (the JSON in its scripts). */
export function pinterestPin(html: string, id: string): PinterestPin | undefined {
  let pictureOnly: PinterestPin | undefined;
  for (const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
    const body = m[1] ?? '';
    if (!body.includes(`"${id}"`)) continue;
    for (const data of jsonObjectsIn(body)) {
      const pin = findPin(data, id);
      if (!pin) continue;
      const vids = pin.videos as Obj | undefined;
      const story = storyBlocks(pin);
      const videos = [...videosOf(vids?.video_list ?? vids?.videoList), ...story.videos];
      const main = imageOf(
        pin.images_orig ??
          pin.imageSpec_orig ??
          (pin.images as Obj | undefined)?.orig ??
          pin.images,
      );
      const images = videos.length ? story.images : [...(main ? [main] : []), ...story.images];
      const title = pinTitle(pin);
      const out: PinterestPin = { id, videos, images };
      if (title) out.title = title;
      if (main) out.thumbnail = main.url;
      if (videos.length) return out;
      // A picture-only copy is kept while a later script may still carry the video (plan 102).
      if (images.length) pictureOnly ??= out;
    }
  }
  return pictureOnly;
}

/**
 * Names for every video pin in a JSON tree (a grid, search results, related pins: plan 102):
 * each of the pin's video files, by URL path, with the pin's title and cover. A grid preloads
 * these files, and without a name every card would wear the page's title.
 */
export function pinterestVideoNames(
  data: unknown,
): { path: string; title: string; thumbnail?: string }[] {
  const out: { path: string; title: string; thumbnail?: string }[] = [];
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 60) return;
    if (isObj(node) && isObj(node.videos)) {
      const vids = node.videos as Obj;
      const title = pinTitle(node);
      if (title) {
        const cover = imageOf(
          node.images_orig ?? node.imageSpec_orig ?? (node.images as Obj | undefined)?.orig,
        );
        for (const v of videosOf(vids.video_list ?? vids.videoList))
          try {
            out.push({
              path: new URL(v.url).pathname,
              title,
              ...(cover ? { thumbnail: cover.url } : {}),
            });
          } catch {}
      }
    }
    for (const v of Array.isArray(node) ? node : Object.values(node as Obj)) walk(v, depth + 1);
  };
  walk(data, 0);
  return out;
}
