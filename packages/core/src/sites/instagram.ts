// Instagram (plan 028, owner's first named site). A reel or post page carries its own media
// data in the HTML it ships (logged out too): `video_dash_manifest` — a complete on-demand
// DASH MPD with absolute file URLs, every quality and the sound — plus caption, owner and
// cover. The extractor hands that MPD to the generic DASH pipeline (as a data: URL, so the
// download step can read it again), which already lists, downloads and merges DASH; the
// network's partial MP4 reads fold into it through the manifest's own references.

/** One picture or video of a post, a carousel or a story. */
export type InstagramMedia =
  | { kind: 'dash'; mpd: string; width?: number; height?: number; hasAudio?: boolean }
  | {
      kind: 'video';
      url: string;
      width?: number;
      height?: number;
      /** Every size of the file, best first — only when there is more than one (plan 091). */
      variants?: { url: string; width: number; height: number }[];
    }
  | { kind: 'image'; url: string; width?: number; height?: number };

export interface InstagramPost {
  /** The shortcode in /reel/<code>/ or /p/<code>/, or the story item's id. */
  code: string;
  /** The first video's manifest (reels, video posts); absent for photo posts. */
  mpd?: string;
  /** Every picture and video, in the order the post shows them (plan 077). */
  media: InstagramMedia[];
  title?: string;
  author?: string;
  thumbnail?: string;
  duration?: number;
}

/** The shortcode of an Instagram post/reel URL, if it is one. */
export function instagramCode(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (!/(^|\.)instagram\.com$/.test(u.hostname)) return undefined;
    return /^\/(?:[\w.]+\/)?(?:reels?|p|tv)\/([\w-]+)/.exec(u.pathname)?.[1];
  } catch {
    return undefined;
  }
}

/** The highlight reel of /stories/highlights/<id>/, as the app's reel id `highlight:<id>`. */
export function instagramHighlight(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (!/(^|\.)instagram\.com$/.test(u.hostname)) return undefined;
    const id = /^\/stories\/highlights\/(\d+)/.exec(u.pathname)?.[1];
    return id ? `highlight:${id}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The user of /stories/<user>/ with no item id (plan 077, his Chrome 2026-10-05): a story opened
 * through Instagram's "View story" gate keeps that address while its frames play.
 */
export function instagramStoryUser(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (!/(^|\.)instagram\.com$/.test(u.hostname)) return undefined;
    const user = /^\/stories\/([\w.]+)\/?$/.exec(u.pathname)?.[1];
    return user && user !== 'highlights' ? user : undefined;
  } catch {
    return undefined;
  }
}

/** The story item id of /stories/<user>/<id>/ (plan 077). */
export function instagramStoryId(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (!/(^|\.)instagram\.com$/.test(u.hostname)) return undefined;
    return /^\/stories\/[\w.]+\/(\d+)/.exec(u.pathname)?.[1];
  } catch {
    return undefined;
  }
}

interface Candidate {
  url?: string;
  width?: number;
  height?: number;
}
interface Item {
  code?: string;
  pk?: string | number;
  id?: string;
  media_type?: number;
  original_width?: number;
  original_height?: number;
  video_dash_manifest?: string | null;
  video_versions?: Candidate[] | null;
  has_audio?: boolean;
  video_duration?: number;
  caption?: { text?: string } | null;
  user?: { username?: string } | null;
  owner?: { username?: string } | null;
  image_versions2?: { candidates?: Candidate[] } | null;
  carousel_media?: Item[] | null;
}

const hasMedia = (o: Item) =>
  typeof o.video_dash_manifest === 'string' ||
  !!o.video_versions?.length ||
  !!o.image_versions2?.candidates?.length ||
  !!o.carousel_media?.length;

/** Which item: a post by shortcode, or a story item by id. */
export type InstagramKey = { code: string } | { pk: string };

const matches = (o: Item, key: InstagramKey) =>
  'code' in key
    ? o.code === key.code
    : String(o.pk ?? '') === key.pk || (o.id ?? '').split('_')[0] === key.pk;

/** The item itself — the one the key names and that carries media; neighbours never match. */
export function findInstagramItem(node: unknown, key: InstagramKey, depth = 0): Item | undefined {
  if (!node || typeof node !== 'object' || depth > 40) return undefined;
  const o = node as Item & Record<string, unknown>;
  if (matches(o, key) && hasMedia(o)) return o;
  for (const v of Array.isArray(node) ? node : Object.values(o)) {
    const hit = findInstagramItem(v, key, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

const biggest = (list?: Candidate[] | null) =>
  [...(list ?? [])]
    .filter((c) => c.url)
    .sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0))[0];

const size = (w?: number, h?: number) => (w && h ? { width: w, height: h } : {});

/** One node's picture or video: the manifest first, then the best MP4, else the best picture. */
function mediaOf(o: Item): InstagramMedia | undefined {
  const w = o.original_width;
  const h = o.original_height;
  if (typeof o.video_dash_manifest === 'string' && o.video_dash_manifest.includes('<MPD'))
    return {
      kind: 'dash',
      mpd: o.video_dash_manifest,
      ...size(w, h),
      ...(o.has_audio === false ? { hasAudio: false } : {}),
    };
  const v = biggest(o.video_versions);
  if (v?.url) {
    const sizes = new Map<string, { url: string; width: number; height: number }>();
    for (const c of o.video_versions ?? [])
      if (c.url && c.width && c.height && !sizes.has(`${c.width}x${c.height}`))
        sizes.set(`${c.width}x${c.height}`, { url: c.url, width: c.width, height: c.height });
    const variants = [...sizes.values()].sort((a, b) => b.width * b.height - a.width * a.height);
    return {
      kind: 'video',
      url: v.url,
      ...size(v.width ?? w, v.height ?? h),
      ...(variants.length > 1 ? { variants } : {}),
    };
  }
  const img = biggest(o.image_versions2?.candidates);
  if (img?.url) return { kind: 'image', url: img.url, ...size(img.width ?? w, img.height ?? h) };
  return undefined;
}

/** The post/story an item is: its media (carousel children in order), caption, owner, cover. */
export function instagramFromItem(item: Item, code: string): InstagramPost | undefined {
  const nodes = item.carousel_media?.length ? item.carousel_media : [item];
  const media = nodes.map(mediaOf).filter((m): m is InstagramMedia => !!m);
  if (!media.length) return undefined;
  const post: InstagramPost = { code, media };
  const first = media.find((m) => m.kind === 'dash');
  if (first?.kind === 'dash') post.mpd = first.mpd;
  const line = item.caption?.text
    ?.split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (line) post.title = line.length > 90 ? `${line.slice(0, 87)}…` : line;
  const author = item.user?.username ?? item.owner?.username;
  if (author) {
    post.author = author;
    if (!post.title)
      post.title = `Instagram ${media.some((m) => m.kind !== 'image') ? 'reel' : 'post'} by @${author}`;
  }
  const thumb = item.image_versions2?.candidates?.[0]?.url;
  if (thumb) post.thumbnail = thumb;
  const dur = post.mpd
    ? /mediaPresentationDuration="PT(?:(\d+)H)?(?:(\d+)M)?([\d.]+)S"/.exec(post.mpd)
    : null;
  if (dur) post.duration = Number(dur[1] ?? 0) * 3600 + Number(dur[2] ?? 0) * 60 + Number(dur[3]);
  else if (item.video_duration) post.duration = item.video_duration;
  return post;
}

type Reel = { id?: unknown; items?: Item[]; title?: unknown; user?: { username?: string } | null };

/** The reel (a highlight) whose id this is, with its items — each story frame in order. */
function findReel(node: unknown, id: string, depth = 0): Reel | undefined {
  if (!node || typeof node !== 'object' || depth > 30) return undefined;
  const o = node as Reel & Record<string, unknown>;
  if (o.id === id && Array.isArray(o.items)) return o;
  for (const v of Array.isArray(node) ? node : Object.values(o)) {
    const hit = findReel(v, id, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

/** A user's current story reel: the reel object whose items belong to `user`. */
function findUserReel(node: unknown, user: string, depth = 0): Reel | undefined {
  if (!node || typeof node !== 'object' || depth > 30) return undefined;
  const o = node as Reel & Record<string, unknown>;
  if (Array.isArray(o.items) && o.items.length && o.user?.username === user) return o;
  for (const v of Array.isArray(node) ? node : Object.values(o)) {
    const hit = findUserReel(v, user, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

/** `user`'s story (/stories/<user>/) as one post of many frames, keyed `story:<user>`. */
export function instagramUserStory(json: unknown, user: string): InstagramPost | undefined {
  const reel = findUserReel(json, user);
  return reel ? reelPost(reel, `story:${user}`) : undefined;
}

/** A highlight reel as one post of many frames: every picture and video, in order. */
export function instagramReel(json: unknown, reelId: string): InstagramPost | undefined {
  const reel = findReel(json, reelId);
  return reel ? reelPost(reel, reelId) : undefined;
}

function reelPost(reel: Reel, reelId: string): InstagramPost | undefined {
  const items = reel?.items ?? [];
  const media = items.map(mediaOf).filter((m): m is InstagramMedia => !!m);
  if (!media.length) return undefined;
  const author = reel?.user?.username ?? items.find((i) => i.user?.username)?.user?.username;
  const name = typeof reel?.title === 'string' && reel.title.trim() ? reel.title.trim() : undefined;
  const post: InstagramPost = { code: reelId, media };
  if (author) post.author = author;
  if (name || author)
    post.title = [name, author ? `story by @${author}` : 'Instagram story']
      .filter(Boolean)
      .join(' — ');
  const first = media.find((m) => m.kind === 'dash');
  if (first?.kind === 'dash') post.mpd = first.mpd;
  return post;
}

/** Each inline `application/json` script of the page that mentions `needle`, parsed. */
function* pageJson(html: string, needle: string): Generator<unknown> {
  for (const m of html.matchAll(
    /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/g,
  )) {
    const body = m[1] ?? '';
    if (!body.includes(needle)) continue;
    try {
      yield JSON.parse(body);
    } catch {}
  }
}

/** A user's story opened directly: its reel may be in the page's own JSON. */
export function instagramUserStoryFromPage(html: string, user: string): InstagramPost | undefined {
  for (const json of pageJson(html, `"username":"${user}"`)) {
    const post = instagramUserStory(json, user);
    if (post) return post;
  }
  return undefined;
}

/** A highlight opened directly: its reel is in the page's own JSON. */
export function instagramReelFromPage(html: string, reelId: string): InstagramPost | undefined {
  for (const json of pageJson(html, `"${reelId}"`)) {
    const post = instagramReel(json, reelId);
    if (post) return post;
  }
  return undefined;
}

/**
 * The post `code` from the page's HTML: its inline JSON is parsed and the post object found by
 * its code, so caption, owner and media are that post's — the page also carries other posts
 * ("More posts from …"), and a text search picked a neighbour's caption (plan 028).
 */
export function instagramPost(html: string, code: string): InstagramPost | undefined {
  for (const json of pageJson(html, `"code":"${code}"`)) {
    const item = findInstagramItem(json, { code });
    const post = item && instagramFromItem(item, code);
    if (post) return post;
  }
  return undefined;
}

/** A data: URL holding the MPD — fetchable again by the download step, nothing to expire. */
export const instagramManifestUrl = (post: { mpd: string }) =>
  `data:application/dash+xml;charset=utf-8,${encodeURIComponent(post.mpd)}`;

const NOT_PROFILES = new Set([
  'explore',
  'reels',
  'reel',
  'p',
  'stories',
  'direct',
  'accounts',
  'about',
  'legal',
  'tv',
]);

/** The username of a profile page (`/<user>/`, its reels and tagged tabs), plan 090. */
export function instagramProfile(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (!/(^|\.)instagram\.com$/.test(u.hostname)) return undefined;
    const user = /^\/([\w.]+)\/(?:reels\/|tagged\/)?$/.exec(u.pathname)?.[1];
    return user && !NOT_PROFILES.has(user) ? user : undefined;
  } catch {
    return undefined;
  }
}

/** A file the page preloads, by URL path, and what it is (plan 090). */
export interface PreloadName {
  path: string;
  title: string;
  thumbnail?: string;
}

const pathOf = (url: string) => {
  try {
    return new URL(url.replace(/&amp;/g, '&')).pathname;
  } catch {
    return undefined;
  }
};

/**
 * Every video file the posts in an API answer can play — MP4 versions and each DASH piece
 * (picture and sound separately) — named by its post: a profile grid preloads them.
 */
export function instagramPreloadNames(json: unknown): PreloadName[] {
  const out: PreloadName[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 40) return;
    const o = node as Item & Record<string, unknown>;
    if (o.code && hasMedia(o)) {
      const post = instagramFromItem(o, o.code);
      const nodes = o.carousel_media?.length ? o.carousel_media : [o];
      const several = nodes.length > 1;
      nodes.forEach((n, i) => {
        if (!post?.title) return;
        const base = several ? `${post.title} (${i + 1})` : post.title;
        const add = (url: string | undefined, sound: boolean) => {
          const path = url && pathOf(url);
          if (!path || seen.has(path)) return;
          seen.add(path);
          const name: PreloadName = { path, title: sound ? `${base} (sound)` : base };
          const thumb = n.image_versions2?.candidates?.[0]?.url ?? post.thumbnail;
          if (thumb) name.thumbnail = thumb;
          out.push(name);
        };
        for (const v of n.video_versions ?? []) add(v.url, false);
        const mpd = n.video_dash_manifest;
        if (typeof mpd === 'string')
          for (const set of mpd.split(/<AdaptationSet/).slice(1)) {
            const sound = /contentType="audio"|mimeType="audio/.test(set);
            for (const m of set.matchAll(/<BaseURL>([^<]+)<\/BaseURL>/g)) add(m[1], sound);
          }
      });
      return;
    }
    for (const v of Array.isArray(node) ? node : Object.values(o)) walk(v, depth + 1);
  };
  walk(json, 0);
  return out;
}

/**
 * Every post an API answer carries, in its order (plan 091: a profile grid listed post by
 * post). With `user`, posts known to be someone else's are left out — answers kept from an
 * earlier page (the feed, another profile) would otherwise join this profile's list.
 */
export function instagramGridPosts(json: unknown, user?: string): InstagramPost[] {
  const out: InstagramPost[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 40) return;
    const o = node as Item & Record<string, unknown>;
    if (typeof o.code === 'string' && hasMedia(o)) {
      const post = seen.has(o.code) ? undefined : instagramFromItem(o, o.code);
      if (post && !(user && post.author && post.author !== user)) {
        seen.add(o.code);
        out.push(post);
      }
      return;
    }
    for (const v of Array.isArray(node) ? node : Object.values(o)) walk(v, depth + 1);
  };
  walk(json, 0);
  return out;
}
