// The fixture server: pages at /p/<id>, media at /m/<protections>/<path>, D15 transports at
// /api/d15 and /ws/d15. Binds 127.0.0.1 on a free port only; the test browser reaches it as
// a.dlext.test / b.dlext.test through HOST_RULES (two origins for cross-origin embeds).
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { extname, join, normalize, sep } from 'node:path';
import { pipeline, Readable, Transform } from 'node:stream';
import type { Protection } from './catalog.ts';
import { ensureMedia, MEDIA_DIR } from './media.ts';
import { apiPlayerAnswer, fixturePage, indexPage, loginPage, type PageContext } from './pages.ts';
import { dynamic } from './playlists.ts';
import {
  enforce,
  HOST_SUFFIX,
  parseProtections,
  protectSegment,
  SESSION_COOKIE,
  SLOW_BYTES_PER_SECOND,
  TRICKLE_BYTES_PER_SECOND,
} from './protect.ts';
import { acceptWebSocket } from './ws.ts';

export const HOSTS = { main: `a${HOST_SUFFIX}`, other: `b${HOST_SUFFIX}` } as const;
/** Chromium flag mapping every fixture host to the server's loopback address. */
export const HOST_RULES = `--host-resolver-rules=MAP *${HOST_SUFFIX} 127.0.0.1`;

const TYPES: Record<string, string> = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.mpd': 'application/dash+xml',
  '.ts': 'video/mp2t',
  '.m4s': 'video/iso.segment',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.flv': 'video/x-flv',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.vtt': 'text/vtt',
  '.png': 'image/png',
  '.bin': 'application/octet-stream',
};

/** D2: the D1 MP4 behind misleading names and types (null = no Content-Type at all). */
const DISGUISED: Record<string, string | null> = {
  'd2/watch.php': 'application/octet-stream',
  'd2/thumb.jpg': 'image/jpeg',
  'd2/stream.bin': 'application/octet-stream',
  'd2/blob': null,
};

export interface FixtureUrls {
  port: number;
  /** Page/media base the test browser uses: http://a.dlext.test:<port>. */
  origin: string;
  /** Same server reached directly, for Node-side requests and ffprobe: http://127.0.0.1:<port>. */
  direct: string;
  /** URL of a fixture page, optionally behind protections. */
  page: (id: string, protect?: Protection[]) => string;
  /** URL of a media path behind protections, reachable from Node (direct). */
  media: (path: string, protect?: Protection[], ttl?: number) => string;
}

export interface FixtureServer extends FixtureUrls {
  close: () => Promise<void>;
}

/** URL helpers for a server already running on `port` (e.g. started by Playwright globalSetup). */
export function fixtureUrls(port: number): FixtureUrls {
  const origin = `http://${HOSTS.main}:${port}`;
  const direct = `http://127.0.0.1:${port}`;
  return {
    port,
    origin,
    direct,
    page: (id, protect = []) =>
      `${origin}/p/${id}${protect.length ? `?protect=${protect.join(',')}` : ''}`,
    media: (path, protect = [], ttl) => `${direct}/m/${protectSegment(protect, ttl)}/${path}`,
  };
}

function cors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (!origin) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Headers', 'Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range');
  res.setHeader('Vary', 'Origin');
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

/** Static file with single-range support (206), the way media servers answer. */
/** Paces a stream to `rate` bytes/s in slices of 0.1 s of data (1 KB to 64 KB): a slow link delivers a little at a time. */
function throttle(rate: number): Transform {
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      const slices: Buffer[] = [];
      const size = Math.max(1024, Math.min(64 * 1024, Math.floor(rate / 10)));
      for (let o = 0; o < chunk.length; o += size) slices.push(chunk.subarray(o, o + size));
      const push = () => {
        if (this.destroyed) return;
        const next = slices.shift();
        if (!next) return done();
        this.push(next);
        setTimeout(push, (next.length / rate) * 1000);
      };
      push();
    },
  });
}

function file(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  type: string | null,
  rate?: number,
): void {
  // pipeline() destroys every stage when the client goes away (no orphaned throttle timers).
  const send = (stream: NodeJS.ReadableStream) =>
    rate ? pipeline(stream, throttle(rate), res, () => {}) : pipeline(stream, res, () => {});
  const size = statSync(path).size;
  const headers: Record<string, string | number> = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  if (type) headers['Content-Type'] = type;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range) {
    const start = range[1] ? Number(range[1]) : size - Number(range[2]);
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': end - start + 1,
    });
    if (req.method === 'HEAD') return void res.end();
    send(createReadStream(path, { start, end }));
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  if (req.method === 'HEAD') return void res.end();
  send(createReadStream(path));
}

/** Byte `i` of the synthetic big file: a cheap pattern a test can verify anywhere. */
export const bigByte = (i: number) => (i * 31 + (i >>> 16)) & 0xff;

/** Plan 024: `mb` MiB of pattern bytes (as video/mp4, never parsed), with range support. */
function bigFile(req: IncomingMessage, res: ServerResponse, mb: number, rate?: number): void {
  const size = Math.max(1, Math.min(4096, mb)) * 1024 * 1024;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let start = 0;
  let end = size - 1;
  const headers: Record<string, string | number> = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Type': 'video/mp4',
  };
  if (range) {
    start = range[1] ? Number(range[1]) : size - Number(range[2]);
    end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': end - start + 1,
    });
  } else res.writeHead(200, { ...headers, 'Content-Length': size });
  if (req.method === 'HEAD') return void res.end();
  let at = start;
  const stream = new Readable({
    read() {
      if (at > end) return void this.push(null);
      const n = Math.min(256 * 1024, end - at + 1);
      const chunk = Buffer.allocUnsafe(n);
      for (let k = 0; k < n; k++) chunk[k] = bigByte(at + k);
      at += n;
      this.push(chunk);
    },
  });
  if (rate) pipeline(stream, throttle(rate), res, () => {});
  else pipeline(stream, res, () => {});
}

/** Resolves a media path inside MEDIA_DIR, refusing traversal. */
function mediaPath(rel: string): string | null {
  const p = normalize(join(MEDIA_DIR, rel));
  return p.startsWith(MEDIA_DIR + sep) && existsSync(p) && statSync(p).isFile() ? p : null;
}

function d15Chunk(n: string): Buffer | null {
  const name = n === 'init' ? 'init.mp4' : `frag-${String(Number(n)).padStart(3, '0')}.m4s`;
  const p = mediaPath(`d15/${name}`);
  return p ? readFileSync(p) : null;
}

async function body(req: IncomingMessage): Promise<URLSearchParams> {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return new URLSearchParams(raw);
}

export async function startFixtureServer(
  opts: { port?: number; log?: (m: string) => void } = {},
): Promise<FixtureServer> {
  await ensureMedia(opts.log);
  const since = Date.now();
  let port = 0;

  const ctxFor = (req: IncomingMessage, url: URL): PageContext => {
    const protect = parseProtections(url.searchParams.get('protect'));
    const ttl = Number(url.searchParams.get('ttl') ?? 120);
    const host = req.headers.host ?? `${HOSTS.main}:${port}`;
    const otherHost = host.startsWith(HOSTS.other) ? HOSTS.main : HOSTS.other;
    const seg = () => protectSegment(protect, ttl);
    // Origin checks only see cross-origin requests, so `origin` media comes from the other
    // host — the CDN-on-another-domain shape real sites have.
    const mediaHost = protect.includes('origin') ? `${otherHost}:${port}` : host;
    return {
      m: (path) => `http://${mediaHost}/m/${seg()}/${path}`,
      other: (path) => `http://${otherHost}:${port}${path}`,
      protect,
      query: url.searchParams,
    };
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://fixture');
    const path = decodeURIComponent(url.pathname);
    cors(req, res);
    if (req.method === 'OPTIONS') return void res.writeHead(204).end();
    try {
      if (path === '/') return send(res, 200, 'text/html; charset=utf-8', indexPage());
      if (path === '/assets/player.js') {
        const js = readFileSync(join(import.meta.dirname, 'assets/player.js'));
        return send(res, 200, 'text/javascript', js);
      }
      if (path === '/login' && req.method === 'POST') {
        const next = (await body(req)).get('next') || '/login';
        res.writeHead(303, {
          'Set-Cookie': `${SESSION_COOKIE}=ok; Path=/; HttpOnly; SameSite=Lax`,
          Location: next,
        });
        return void res.end();
      }
      if (path === '/logout' && req.method === 'POST') {
        res.writeHead(303, {
          'Set-Cookie': `${SESSION_COOKIE}=; Path=/; Max-Age=0`,
          Location: '/login',
        });
        return void res.end();
      }
      if (path === '/login') {
        const loggedIn = (req.headers.cookie ?? '').includes(`${SESSION_COOKIE}=ok`);
        const next = url.searchParams.get('next') ?? '/login';
        return send(res, 200, 'text/html; charset=utf-8', loginPage(next, loggedIn));
      }
      if (path === '/p/big') {
        // Plan 024: links only, so nothing plays; detection reads them from the DOM.
        const c = ctxFor(req, url);
        const loops = Number(url.searchParams.get('loops') ?? 1);
        const mb = Number(url.searchParams.get('mb') ?? 1);
        return send(
          res,
          200,
          'text/html; charset=utf-8',
          `<!doctype html><title>Big — dlext fixture</title><body data-state="ready"><a id="hls" href="${c.m(`big/index.m3u8?loops=${loops}`)}">HLS × ${loops}</a> <a id="file" href="${c.m(`big/file.mp4?mb=${mb}`)}">file ${mb} MiB</a><p id="status">ready</p>`,
        );
      }
      if (path.startsWith('/p/')) {
        const html = fixturePage(path.slice(3), ctxFor(req, url));
        if (html) return send(res, 200, 'text/html; charset=utf-8', html);
      }
      if (path === '/api/x/player')
        return send(res, 200, 'application/json', apiPlayerAnswer(url.searchParams));
      if (path === '/api/d15/chunk') {
        const chunk = d15Chunk(url.searchParams.get('n') ?? '');
        if (!chunk) return send(res, 404, 'text/plain', 'no such chunk');
        const d = Buffer.from(chunk.map((b) => b ^ 0x5a)).toString('base64');
        return send(res, 200, 'application/json', JSON.stringify({ d }));
      }
      const m = /^\/m\/([^/]+)\/(.+)$/.exec(path);
      if (m?.[1] && m[2]) {
        const [, segment, rel] = m;
        const { deny, release } = enforce(segment, req);
        const parts = segment.split('+');
        const rate = parts.includes('trickle')
          ? TRICKLE_BYTES_PER_SECOND
          : parts.includes('slow')
            ? SLOW_BYTES_PER_SECOND
            : undefined;
        res.on('close', release);
        if (deny) return send(res, deny[0], 'text/plain', deny[1]);
        if (rel === 'big/file.mp4')
          return bigFile(req, res, Number(url.searchParams.get('mb') ?? 1), rate);
        const gen = dynamic(rel, url.searchParams, since);
        if (gen) return send(res, 200, gen.type, gen.body);
        if (rel in DISGUISED) {
          const p = mediaPath('d1/video.mp4');
          if (p) return file(req, res, p, DISGUISED[rel] ?? null, rate);
        }
        const p = mediaPath(rel);
        if (p) {
          const smooth = rel.includes('.ism/');
          const type = smooth ? (rel.endsWith('/Manifest') ? 'text/xml' : 'video/mp4') : null;
          return file(req, res, p, type ?? TYPES[extname(p)] ?? 'application/octet-stream', rate);
        }
      }
      send(res, 404, 'text/plain', `no fixture at ${path}`);
    } catch (e) {
      send(res, 500, 'text/plain', String(e));
    }
  });

  const upgraded = new Set<Socket>();
  server.on('upgrade', (req, socket: Socket) => {
    if (!req.url?.startsWith('/ws/d15')) return void socket.destroy();
    upgraded.add(socket);
    socket.on('close', () => upgraded.delete(socket));
    acceptWebSocket(req, socket, (text, reply) => {
      const chunk = d15Chunk(text.replace(/^frag:/, ''));
      if (chunk) reply(chunk);
    });
  });

  // Never SO_REUSEADDR-style sharing: a busy port must fail loudly (global 2-1-1).
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port: opts.port ?? 0, host: '127.0.0.1', exclusive: true }, resolve);
  });
  port = (server.address() as AddressInfo).port;
  const urls = fixtureUrls(port);
  opts.log?.(`fixtures: serving ${urls.origin} (direct ${urls.direct})`);

  return {
    ...urls,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of upgraded) s.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
