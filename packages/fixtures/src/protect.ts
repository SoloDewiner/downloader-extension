// Server-side protections a fixture can switch on (docs/research/04 §B). They live in the URL
// path — /m/<protections>/<file> — so relative playlist/segment URIs inherit them.
import { createHmac } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { PROTECTIONS, type Protection } from './catalog.ts';

const SECRET = 'downloader-extension-fixtures';
export const SESSION_COOKIE = 'vg_session';
/** Every fixture host maps to 127.0.0.1 inside the test browser (see HOST_RULES). */
export const HOST_SUFFIX = '.dlext.test';
/** `slow` streams media at this rate, so tests can act mid-download. */
export const SLOW_BYTES_PER_SECOND = 512 * 1024;
export const TRICKLE_BYTES_PER_SECOND = 16 * 1024;
/** Concurrent requests per client before `ratelimit` answers 429. */
export const RATE_LIMIT = 4;

function sign(exp: number): string {
  return createHmac('sha256', SECRET).update(String(exp)).digest('hex').slice(0, 16);
}

/** The `/m/<segment>/` path segment for a set of protections; `signed` expires after ttl s. */
export function protectSegment(list: readonly Protection[], ttl = 120, now = Date.now()): string {
  if (list.length === 0) return 'open';
  return list
    .map((p) => {
      if (p !== 'signed') return p;
      const exp = Math.floor(now / 1000) + ttl;
      return `signed.${exp}.${sign(exp)}`;
    })
    .join('+');
}

export function parseProtections(raw: string | null | undefined): Protection[] {
  return (raw ?? '')
    .split(/[,+]/)
    .map((p) => p.trim())
    .filter((p): p is Protection => (PROTECTIONS as readonly string[]).includes(p));
}

function fixtureOrigin(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const { hostname } = new URL(value);
    return hostname.endsWith(HOST_SUFFIX) || hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function hasSession(req: IncomingMessage): boolean {
  return (req.headers.cookie ?? '').split(/;\s*/).includes(`${SESSION_COOKIE}=ok`);
}

const inFlight = new Map<string, number>();

/**
 * Checks one request against its protection segment. Returns null when allowed, else the
 * status + reason to answer with. `release` must run when the response ends (ratelimit).
 */
export function enforce(
  segment: string,
  req: IncomingMessage,
  now = Date.now(),
): { deny: [number, string] | null; release: () => void } {
  let release = () => {};
  if (segment === 'open') return { deny: null, release };
  // ratelimit last, so a later denial can't leak its in-flight slot.
  const parts = segment.split('+');
  for (const part of [
    ...parts.filter((p) => p !== 'ratelimit'),
    ...parts.filter((p) => p === 'ratelimit'),
  ]) {
    const [name, exp, sig] = part.split('.');
    switch (name) {
      case 'referer':
        if (!fixtureOrigin(req.headers.referer))
          return { deny: [403, 'referer required'], release };
        break;
      case 'origin':
        if (!fixtureOrigin(req.headers.origin)) return { deny: [403, 'origin required'], release };
        break;
      case 'cookie':
        if (!hasSession(req)) return { deny: [401, 'login required'], release };
        break;
      case 'signed': {
        const e = Number(exp);
        if (!sig || sign(e) !== sig) return { deny: [403, 'bad signature'], release };
        if (e * 1000 < now) return { deny: [410, 'signed URL expired'], release };
        break;
      }
      case 'slow':
      case 'trickle':
        break;
      case 'mobile':
        if (!/Mobile|Android|iPhone/.test(req.headers['user-agent'] ?? ''))
          return { deny: [403, 'mobile user agent required'], release };
        break;
      case 'ratelimit': {
        const key = req.socket.remoteAddress ?? '?';
        const n = inFlight.get(key) ?? 0;
        if (n >= RATE_LIMIT) return { deny: [429, 'too many concurrent requests'], release };
        inFlight.set(key, n + 1);
        release = () => inFlight.set(key, (inFlight.get(key) ?? 1) - 1);
        break;
      }
      default:
        return { deny: [400, `unknown protection ${part}`], release };
    }
  }
  return { deny: null, release };
}
