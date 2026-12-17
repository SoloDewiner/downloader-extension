// X / Twitter (plan 079). A post's media come in the app's own GraphQL answers (TweetDetail,
// timelines): the post object is found by its id (`rest_id`) — the answer also carries the
// replies and quoted posts around it. Pictures at their original size, videos and GIFs as the
// best MP4 variant (the HLS variant names the same video).

export type XMedia =
  | {
      kind: 'video';
      url: string;
      width?: number;
      height?: number;
      duration?: number;
      poster?: string;
      /** Every MP4 size the post offers, best first (plan 079: quality choice). */
      variants: XVariant[];
    }
  | { kind: 'image'; url: string; width?: number; height?: number };

export interface XVariant {
  url: string;
  width?: number;
  height?: number;
  /** bits per second */
  bitrate?: number;
}

export interface XPost {
  id: string;
  title?: string;
  author?: string;
  media: XMedia[];
}

/** The post id of /<user>/status/<id> or /i/status/<id> on x.com or twitter.com. */
export function xStatusId(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (!/(^|\.)(x|twitter)\.com$/.test(u.hostname)) return undefined;
    return /^\/(?:[\w]+|i(?:\/web)?)\/status\/(\d+)/.exec(u.pathname)?.[1];
  } catch {
    return undefined;
  }
}

interface Variant {
  content_type?: string;
  bitrate?: number;
  url?: string;
}
interface Entity {
  type?: string;
  media_url_https?: string;
  original_info?: { width?: number; height?: number };
  video_info?: { duration_millis?: number; variants?: Variant[] };
}
interface Tweet {
  rest_id?: string;
  legacy?: {
    full_text?: string;
    extended_entities?: { media?: Entity[] };
  };
  core?: {
    user_results?: {
      result?: { legacy?: { screen_name?: string }; core?: { screen_name?: string } };
    };
  };
  tweet?: Tweet;
}

/** The post object whose id this is; a visibility wrapper (`tweet`) is looked through. */
function findTweet(node: unknown, id: string, depth = 0): Tweet | undefined {
  if (!node || typeof node !== 'object' || depth > 50) return undefined;
  const o = node as Tweet & Record<string, unknown>;
  if (o.rest_id === id && o.legacy) return o;
  for (const v of Array.isArray(node) ? node : Object.values(o)) {
    const hit = findTweet(v, id, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

const dims = (url: string, e: Entity) => {
  const m = /\/(\d+)x(\d+)\//.exec(url);
  const width = m ? Number(m[1]) : e.original_info?.width;
  const height = m ? Number(m[2]) : e.original_info?.height;
  return width && height ? { width, height } : {};
};

function mediaOf(e: Entity): XMedia | undefined {
  if (e.type === 'photo' && e.media_url_https) {
    const u = new URL(e.media_url_https);
    // name=orig is the uploaded picture itself.
    const ext = /\.(\w+)$/.exec(u.pathname)?.[1] ?? 'jpg';
    const url = `${u.origin}${u.pathname.replace(/\.\w+$/, '')}?format=${ext}&name=orig`;
    const w = e.original_info?.width;
    const h = e.original_info?.height;
    return { kind: 'image', url, ...(w && h ? { width: w, height: h } : {}) };
  }
  // The HLS variant carries the same sizes as the MP4 ones: only the MP4s are offered.
  const variants: XVariant[] = (e.video_info?.variants ?? [])
    .filter((v): v is Variant & { url: string } => v.content_type === 'video/mp4' && !!v.url)
    .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0))
    .map((v) => ({ url: v.url, ...dims(v.url, e), ...(v.bitrate ? { bitrate: v.bitrate } : {}) }));
  const best = variants[0];
  if (!best) return undefined;
  return {
    kind: 'video',
    url: best.url,
    ...(best.width && best.height ? { width: best.width, height: best.height } : {}),
    variants,
    ...(e.video_info?.duration_millis ? { duration: e.video_info.duration_millis / 1000 } : {}),
    ...(e.media_url_https ? { poster: e.media_url_https } : {}),
  };
}

/** The post `id` in an API answer: its media in order, its first line of text, its author. */
export function xPost(json: unknown, id: string): XPost | undefined {
  const tw = findTweet(json, id);
  const media = (tw?.legacy?.extended_entities?.media ?? [])
    .map(mediaOf)
    .filter((m): m is XMedia => !!m);
  if (!tw || !media.length) return undefined;
  const post: XPost = { id, media };
  const named = postTitle(tw, media);
  if (named.author) post.author = named.author;
  if (named.title) post.title = named.title;
  return post;
}

/** A post's first line of text, else "X video by @user"; and its author. */
function postTitle(tw: Tweet, media: XMedia[]): { title?: string; author?: string } {
  const user = tw.core?.user_results?.result;
  const author = user?.core?.screen_name ?? user?.legacy?.screen_name;
  const line = tw.legacy?.full_text
    ?.replace(/https:\/\/t\.co\/\w+/g, '')
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  const title = line
    ? line.length > 90
      ? `${line.slice(0, 87)}…`
      : line
    : author
      ? `${media.some((m) => m.kind === 'video') ? 'X video' : 'X post'} by @${author}`
      : undefined;
  return { ...(title ? { title } : {}), ...(author ? { author } : {}) };
}

/**
 * Plan 102: a timeline (search, home, profile) plays many posts' videos as HLS; each answer's
 * posts name every address of their videos — the playlist and the MP4s — by path, so each
 * card carries its post's words instead of "video.twimg.com".
 */
export function xVideoNames(json: unknown): { path: string; title: string; thumbnail?: string }[] {
  const out: { path: string; title: string; thumbnail?: string }[] = [];
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 60) return;
    const tw = node as Tweet;
    const entities = tw.rest_id ? (tw.legacy?.extended_entities?.media ?? []) : [];
    const videos = entities.filter((e) => e.video_info?.variants?.length);
    if (videos.length) {
      const { title } = postTitle(
        tw,
        videos.map(mediaOf).filter((m): m is XMedia => !!m),
      );
      if (title)
        for (const [i, e] of videos.entries())
          for (const v of e.video_info?.variants ?? [])
            try {
              if (!v.url) continue;
              out.push({
                path: new URL(v.url).pathname,
                title: videos.length > 1 ? `${title} (${i + 1})` : title,
                ...(e.media_url_https ? { thumbnail: e.media_url_https } : {}),
              });
            } catch {}
    }
    for (const v of Array.isArray(node) ? node : Object.values(node as Record<string, unknown>))
      walk(v, depth + 1);
  };
  walk(json, 0);
  return out;
}
