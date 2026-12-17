// URL identity: two requests for the same video must produce the same key even when players add
// range or cache-busting parameters (CocoCut's "ignore param" setting, research/02).

/** Query parameters that never change which resource is meant. Settings may extend (plan 014). */
export const DEFAULT_IGNORED_PARAMS = ['range', 'bytes', 'bytestart', 'byteend', '_'];

export function normalizeUrl(
  url: string,
  ignored: readonly string[] = DEFAULT_IGNORED_PARAMS,
): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  u.hash = '';
  // An encoded slash names the same path (archive.org lists `Content%2Ffile.mp4`, plan 102).
  u.pathname = u.pathname.replace(/%2F/gi, '/');
  // archive.org's player reads /serve/<item>/<file>, its links /download/<item>/<file>: one file.
  // JW Player answers the same /manifests/<id>.m3u8 on both of its hosts (AP News, plan 102).
  if (u.hostname === 'content.jwplatform.com') u.hostname = 'cdn.jwplayer.com';
  if (/(^|\.)archive\.org$/.test(u.hostname))
    u.pathname = u.pathname.replace(/^\/serve\//, '/download/');
  const drop = new Set(ignored.map((p) => p.toLowerCase()));
  const kept = [...u.searchParams].filter(([k]) => !drop.has(k.toLowerCase()));
  kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  u.search = new URLSearchParams(kept).toString();
  return u.href;
}

/**
 * The Referer the browser itself would send when `doc` loads `url` (default policy,
 * strict-origin-when-cross-origin): the full page URL same-origin, its origin cross-origin.
 * Element/DOM/hook sources (plan 008) record it, so our own fetches pass referer checks like the page's.
 */
export function defaultReferer(doc: string | undefined, url: string): string | undefined {
  if (!doc || !/^https?:/.test(doc)) return undefined;
  try {
    const d = new URL(doc);
    const u = new URL(url, doc);
    if (d.protocol === 'https:' && u.protocol === 'http:') return undefined;
    return d.origin === u.origin ? d.href.split('#')[0] : `${d.origin}/`;
  } catch {
    return undefined;
  }
}

/**
 * Plan 107: hosts that serve a known lower-quality copy beside the original — the address of
 * the original, or the same address. Imgur feeds play `<id>_lq.mp4`; `<id>.mp4` is the upload.
 */
export function bestUrl(url: string): string {
  const m = /^(https:\/\/i\.imgur\.com\/\w+)_lq\.mp4(?:$|[?#])/.exec(url);
  return m ? `${m[1]}.mp4` : url;
}

const PATH_QUALITY = /([-_/])(\d{3,4})p(?=[-_/.]|$)/;

/**
 * Plan 111: a file URL that names its quality in the path (Namasha `…/<id>-720p/…`): the key
 * shared by its other qualities, and the height. Undefined when the path names none.
 */
export function qualityKey(url: string): { key: string; height: number } | undefined {
  try {
    const u = new URL(url);
    const q = PATH_QUALITY.exec(u.pathname);
    if (!q) return undefined;
    // Every mention of it ("…/<id>-720p/<title>-720p.mp4"), not only the first.
    const all = new RegExp(PATH_QUALITY.source, 'g');
    return { key: `${u.host}${u.pathname.replace(all, '$1{q}')}`, height: Number(q[2]) };
  } catch {
    return undefined;
  }
}
