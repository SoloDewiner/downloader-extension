// TikTok (plan 078): a video page (`/@user/video/<id>`) ships the video's item in its rehydration
// JSON (`__UNIVERSAL_DATA_FOR_REHYDRATION__`, older pages `SIGI_STATE`): caption, author, cover,
// duration and the play address the player fetches. Reading it gives the card its real title
// and folds into the file the network already saw (same URL), instead of a third card.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const num = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v)
    ? v
    : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v)
      ? Number(v)
      : undefined;

export interface TiktokVideo {
  id: string;
  title?: string;
  author?: string;
  cover?: string;
  /** seconds */
  duration?: number;
  /** The address the page's player plays (best first when the page lists several). */
  url: string;
  width?: number;
  height?: number;
  size?: number;
  /** Every encode the page lists (`bitrateInfo`), best first: quality choice. */
  variants?: TiktokVariant[];
}

export interface TiktokVariant {
  url: string;
  width?: number;
  height?: number;
  /** bits per second */
  bitrate?: number;
  /** bytes */
  size?: number;
  /** 'avc1' / 'hvc1' */
  codecs?: string;
}

/** The post id of a TikTok video or photo-post URL (`/video/<id>`, `/photo/<id>`). */
export function tiktokVideoId(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (!/(^|\.)tiktok\.com$/.test(u.hostname)) return undefined;
    return /\/(?:video|photo)\/(\d+)/.exec(u.pathname)?.[1];
  } catch {
    return undefined;
  }
}

function findItem(node: unknown, id: string, depth = 0): Obj | undefined {
  if (!node || typeof node !== 'object' || depth > 40) return undefined;
  if (isObj(node) && String(node.id ?? '') === id && (isObj(node.video) || isObj(node.imagePost)))
    return node;
  for (const v of Array.isArray(node) ? node : Object.values(node as Obj)) {
    const hit = findItem(v, id, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

const firstUrl = (v: unknown): string | undefined => {
  if (typeof v === 'string') return str(v);
  if (isObj(v)) {
    const list = v.UrlList ?? v.urlList ?? v.url_list;
    if (Array.isArray(list)) return list.map(str).find(Boolean);
  }
  return undefined;
};

/** The item with this id from the page's JSON scripts. */
export function tiktokItem(json: unknown[], id: string): TiktokVideo | undefined {
  for (const data of json) {
    const item = findItem(data, id);
    if (!item) continue;
    const v = item.video as Obj;
    const play = firstUrl(v.playAddr) ?? firstUrl(v.downloadAddr);
    if (!play) continue;
    const out: TiktokVideo = { id, url: play };
    const desc = str(item.desc);
    const author = isObj(item.author)
      ? (str(item.author.uniqueId) ?? str(item.author.nickname))
      : str(item.author);
    if (author) out.author = author;
    const title = desc
      ? desc.replace(/\s+/g, ' ').slice(0, 120)
      : author
        ? `@${author}`
        : undefined;
    if (title) out.title = title;
    const cover = str(v.originCover) ?? str(v.cover) ?? str(v.dynamicCover);
    if (cover) out.cover = cover;
    const duration = num(v.duration);
    if (duration) out.duration = duration;
    const w = num(v.width);
    const h = num(v.height);
    if (w && h) Object.assign(out, { width: w, height: h });
    // The play address's own entry in the bitrate list carries its size.
    const rates = Array.isArray(v.bitrateInfo) ? v.bitrateInfo.filter(isObj) : [];
    const mine = rates.find((r) => isObj(r.PlayAddr) && firstUrl(r.PlayAddr) === play);
    const size = mine && isObj(mine.PlayAddr) ? num(mine.PlayAddr.DataSize) : undefined;
    if (size) out.size = size;
    const variants: TiktokVariant[] = [];
    for (const r of rates) {
      const addr = isObj(r.PlayAddr) ? r.PlayAddr : undefined;
      const url = firstUrl(addr);
      if (!addr || !url || variants.some((x) => x.url === url)) continue;
      const x: TiktokVariant = { url };
      const vw = num(addr.Width);
      const vh = num(addr.Height);
      if (vw && vh) Object.assign(x, { width: vw, height: vh });
      const bitrate = num(r.Bitrate);
      if (bitrate) x.bitrate = bitrate;
      const bytes = num(addr.DataSize);
      if (bytes) x.size = bytes;
      const codec = str(r.CodecType);
      if (codec)
        x.codecs = /265|hevc|hvc/i.test(codec) ? 'hvc1' : /264|avc/i.test(codec) ? 'avc1' : codec;
      variants.push(x);
    }
    const side = (x: TiktokVariant) => Math.min(x.width ?? 0, x.height ?? 0);
    variants.sort((a, b) => side(b) - side(a) || (b.bitrate ?? 0) - (a.bitrate ?? 0));
    if (variants.length > 1) out.variants = variants;
    return out;
  }
  return undefined;
}

export interface TiktokPhotos {
  id: string;
  title?: string;
  author?: string;
  /** The post's pictures, in order, at the size the page holds. */
  images: { url: string; width?: number; height?: number }[];
}

/** A photo post (`/@user/photo/<id>`): the item's `imagePost.images`, in order. */
export function tiktokPhotos(json: unknown[], id: string): TiktokPhotos | undefined {
  for (const data of json) {
    const item = findItem(data, id);
    const post = item && isObj(item.imagePost) ? item.imagePost : undefined;
    const list = post && Array.isArray(post.images) ? post.images.filter(isObj) : [];
    const images: TiktokPhotos['images'] = [];
    for (const i of list) {
      const url = firstUrl(i.imageURL) ?? firstUrl(i.displayImage);
      if (!url || images.some((x) => x.url === url)) continue;
      const w = num(i.imageWidth);
      const h = num(i.imageHeight);
      images.push({ url, ...(w && h ? { width: w, height: h } : {}) });
    }
    if (!item || !images.length) continue;
    const out: TiktokPhotos = { id, images };
    const author = isObj(item.author)
      ? (str(item.author.uniqueId) ?? str(item.author.nickname))
      : str(item.author);
    if (author) out.author = author;
    const desc = str(item.desc);
    const title = desc
      ? desc.replace(/\s+/g, ' ').slice(0, 120)
      : author
        ? `@${author}`
        : undefined;
    if (title) out.title = title;
    return out;
  }
  return undefined;
}
