// What a manifest points at — enough to tell that a variant playlist, a DASH BaseURL file or a
// segment belongs to an already-detected Media instead of being a new video. Full parsing
// (renditions, tracks) is plan 006; this only extracts references.
import { normalizeUrl } from './normalize.ts';

export interface ManifestRefs {
  /** Normalised URLs the manifest references directly. */
  urls: string[];
  /** Regex sources for templated references ($Number$, $Time$, {start time}). */
  patterns: string[];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function resolve(ref: string, base: string): string | null {
  try {
    return new URL(ref, base).href;
  } catch {
    return null;
  }
}

/**
 * A playlist address signed in its path or its query (plan 063, Dailymotion: `/sec2(<230 chars>)/…/manifest
 * .m3u8`): the site signs every answer afresh, so the player's copy and ours name the same
 * variant with different signatures. The same address with any signature is the same variant.
 */
function signedPattern(url: string): string | null {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/');
    const signedPath = parts.some((p) => p.length >= 64);
    // Signed in the query instead (Aparat: `<40-hex>-720p.apt/chunk.m3u8?wmsAuthSign=…`): the
    // same path — one that names the video itself — with any query.
    const signedQuery = u.search.length > 1 && parts.some((p) => p.length >= 24);
    if (!signedPath && !signedQuery) return null;
    const path = parts.map((p) => (p.length >= 64 ? '[^/]{32,}' : escapeRe(p))).join('/');
    return `^${escapeRe(u.origin)}${path}(\\?|$)`;
  } catch {
    return null;
  }
}

/**
 * A playlist whose path names the video by a long id (plan 028, Aparat: the master names
 * `aspb20.cdn.asset…/<40-hex>-720p.mp4/chunk.m3u8`, the player loads `aspb20.asset…/<40-hex>
 * -720p.apt/chunk.m3u8`): the same id-carrying name on any host, with any extension, is the
 * same variant. Only a hash-long id counts — a short name could be another video's.
 */
function idPattern(url: string): string | null {
  try {
    const parts = new URL(url).pathname.split('/');
    if (!parts.some((p) => p.length < 64 && /[0-9a-f]{32,}/i.test(p))) return null;
    const path = parts
      .map((p) => {
        if (p.length >= 64 || !/[0-9a-f]{32,}/i.test(p)) return escapeRe(p);
        const dot = p.lastIndexOf('.');
        return dot > 0 ? `${escapeRe(p.slice(0, dot))}\\.[A-Za-z0-9]{1,5}` : escapeRe(p);
      })
      .join('/');
    return `^https?://[^/]+${path}(\\?|$)`;
  } catch {
    return null;
  }
}

function hls(text: string, base: string): ManifestRefs {
  const urls: string[] = [];
  const patterns: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (!line.startsWith('#')) {
      const u = resolve(line, base);
      if (u) urls.push(u);
      const p = u && /\.m3u8(?:[?#]|$)/i.test(u) ? signedPattern(u) : null;
      if (p) patterns.push(p);
      const byId = u && /\.m3u8(?:[?#]|$)/i.test(u) ? idPattern(u) : null;
      if (byId) patterns.push(byId);
      continue;
    }
    for (const m of line.matchAll(/URI="([^"]+)"/g)) {
      const u = m[1] && !m[1].startsWith('skd:') ? resolve(m[1], base) : null;
      if (u) urls.push(u);
    }
  }
  return { urls, patterns };
}

/** Turns a DASH template into a regex over absolute URLs. */
function templatePattern(template: string, base: string): string | null {
  const token = 'vgtpl0';
  const abs = resolve(
    template.replace(/\$(RepresentationID|Number|Time|Bandwidth)(%0\d+d)?\$/g, token),
    base,
  );
  return abs ? `^${escapeRe(abs).replaceAll(token, '[^/?#]+')}$` : null;
}

/** XML text as written: `&amp;` in a URL is `&`. */
const xmlText = (t: string) =>
  t
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

function dash(text: string, base: string): ManifestRefs {
  const urls: string[] = [];
  const patterns: string[] = [];
  // BaseURL nesting is approximated: MPD-level BaseURL applies to everything below it.
  const mpdBase = /<MPD[\s\S]*?>\s*<BaseURL>([^<]+)<\/BaseURL>/.exec(text)?.[1];
  const root = (mpdBase && resolve(mpdBase.trim(), base)) || base;
  for (const m of text.matchAll(/<BaseURL>([^<]+)<\/BaseURL>/g)) {
    const u = m[1] ? resolve(xmlText(m[1].trim()), root) : null;
    if (!u) continue;
    urls.push(u);
    // A signed CDN file is read with its own query (byte ranges, tokens: plan 028, Instagram):
    // the same path with any query is the same file.
    const q = u.indexOf('?');
    if (q > 0) patterns.push(`^${escapeRe(u.slice(0, q))}(\\?|$)`);
  }
  for (const m of text.matchAll(/\b(?:initialization|media|sourceURL)="([^"]+)"/g)) {
    const ref = m[1];
    if (!ref) continue;
    if (ref.includes('$')) {
      const p = templatePattern(ref, root);
      if (p) patterns.push(p);
    } else {
      const u = resolve(ref, root);
      if (u) urls.push(u);
    }
  }
  return { urls, patterns };
}

function smooth(text: string, base: string): ManifestRefs {
  const patterns: string[] = [];
  for (const m of text.matchAll(/Url="([^"]+)"/g)) {
    const t = m[1];
    if (!t) continue;
    const prefix = resolve(t.split('{')[0] ?? '', base);
    if (prefix) patterns.push(`^${escapeRe(prefix)}`);
  }
  return { urls: [], patterns };
}

export function manifestRefs(
  format: 'hls' | 'dash' | 'smooth',
  text: string,
  url: string,
): ManifestRefs {
  const r =
    format === 'hls' ? hls(text, url) : format === 'dash' ? dash(text, url) : smooth(text, url);
  return {
    urls: [...new Set(r.urls.map((u) => normalizeUrl(u)))],
    patterns: [...new Set(r.patterns)],
  };
}

/** True when an HLS playlist is a master (lists variants, not segments). */
export function isHlsMaster(text: string): boolean {
  return /#EXT-X-STREAM-INF/.test(text);
}

/** True when an HLS playlist is still growing (no ENDLIST, not VOD). */
export function isHlsLive(text: string): boolean {
  return (
    !isHlsMaster(text) && !/#EXT-X-ENDLIST/.test(text) && !/#EXT-X-PLAYLIST-TYPE:VOD/.test(text)
  );
}
