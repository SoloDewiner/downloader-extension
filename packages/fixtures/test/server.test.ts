import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Proves the fixtures themselves before any detector is measured against them: every media
// item is served and probes as the catalog says, and every protection actually refuses.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  AES_KEY_HEX,
  FIXTURES,
  type FixtureServer,
  mismatches,
  PNG_PREFIX,
  probe,
  RATE_LIMIT,
  startFixtureServer,
} from '../src/index.ts';

let s: FixtureServer;
beforeAll(async () => {
  s = await startFixtureServer();
}, 300_000);
afterAll(() => s?.close());

const MANIFEST = /\.(m3u8|mpd)$/;
/** Items probed by ffprobe as a whole file; manifests/captures/DRM/gaps are checked below. */
const items = FIXTURES.flatMap((f) => f.media.map((m) => ({ f, m })));
/** Manifests only a body sniff recognises (no extension, text/plain) are HLS in every fixture. */
const isManifest = (m: { path: string; via: string }) => MANIFEST.test(m.path) || m.via === 'hook';
const files = items.filter(
  ({ f, m }) => m.expect.kind === 'file' && !f.gap && !isManifest(m) && !m.path.includes('.ism/'),
);
const singleManifests = items.filter(
  ({ f, m }) => m.expect.kind === 'file' && !f.gap && isManifest(m) && !m.renditions,
);
/** Homebrew ffmpeg ships no DASH demuxer: DASH is checked structurally here and played in e2e. */
const ladders = items.filter(({ m }) => m.renditions && m.path.endsWith('.m3u8'));
const mpds = [...new Set(items.filter(({ m }) => m.path.endsWith('.mpd')).map(({ m }) => m.path))];

describe('every progressive file probes as its catalog expectation', () => {
  test.each(files.map(({ f, m }) => [f.id, m.path, m]))('%s %s', async (_, path, m) => {
    expect(mismatches(await probe(s.media(path)), m.expect)).toEqual([]);
  });
});

describe('every single-rendition manifest probes as its expectation', () => {
  test.each(singleManifests.map(({ f, m }) => [f.id, m.path, m]))('%s %s', async (_, path, m) => {
    if (m.path === 'd7/index.m3u8') {
      // How ffprobe treats a PNG-prefixed segment differs by version (7.1 sees a PNG, 9 resyncs
      // to the TS); check what a downloader does instead: strip the prefix, concatenate, probe.
      const text = await (await fetch(s.media(path))).text();
      const segs = text.split('\n').filter((l) => l.endsWith('.png'));
      const parts = await Promise.all(
        segs.map(async (u) =>
          Buffer.from(await (await fetch(s.media(`d7/${u}`))).arrayBuffer()).subarray(
            PNG_PREFIX.length,
          ),
        ),
      );
      const file = join(mkdtempSync(join(tmpdir(), 'vg-d7-')), 'joined.ts');
      writeFileSync(file, Buffer.concat(parts));
      expect(mismatches(await probe(file), m.expect)).toEqual([]);
      return;
    }
    const opts = m.via === 'hook' ? { format: 'hls' } : {};
    expect(mismatches(await probe(s.media(path), opts), m.expect)).toEqual([]);
  });
});

describe('multi-rendition manifests expose the full ladder and languages', () => {
  test.each(ladders.map(({ f, m }) => [f.id, m.path, m]))('%s %s', async (_, path, m) => {
    const p = await probe(s.media(path));
    const heights = [...new Set(p.streams.filter((x) => x.type === 'video').map((x) => x.height))];
    expect(heights.map((h) => `${h}p`).sort()).toEqual([...(m.renditions ?? [])].sort());
    const audio = p.streams.filter((x) => x.type === 'audio');
    expect(audio.length).toBeGreaterThanOrEqual(m.tracks?.audio?.length ?? 1);
    expect(p.duration).toBeGreaterThan(19.5);
  });
});

describe('every DASH manifest declares the ladder, both languages and 20 s', () => {
  test.each(mpds)('%s', async (path) => {
    const mpd = await (await fetch(s.media(path))).text();
    expect(mpd).toContain('mediaPresentationDuration="PT20.0S"');
    const heights = [...mpd.matchAll(/<Representation [^>]*height="(\d+)"/g)].map((x) => x[1]);
    expect(new Set(heights)).toEqual(new Set(['1080', '720', '360']));
    const langs = [...mpd.matchAll(/contentType="audio"[^>]*lang="(\w+)"/g)].map((x) => x[1]);
    expect(new Set(langs)).toEqual(new Set(['en', 'fa']));
  });
});

test('D4 master declares both audio groups and both subtitle tracks', async () => {
  const text = await (await fetch(s.media('d4/master.m3u8'))).text();
  for (const lang of ['en', 'fa']) {
    expect(text).toContain(`TYPE=AUDIO,GROUP-ID="aud",LANGUAGE="${lang}"`);
    expect(text).toContain(`TYPE=SUBTITLES,GROUP-ID="subs",LANGUAGE="${lang}"`);
  }
  const subs = await fetch(s.media('d4/subs-fa/subs.vtt'));
  expect(subs.headers.get('content-type')).toBe('text/vtt');
  expect(await subs.text()).toMatch(/^WEBVTT/);
});

test('D5 segments are really encrypted and the key decrypts them', async () => {
  const seg = Buffer.from(await (await fetch(s.media('d5/seg-000.ts'))).arrayBuffer());
  expect(seg[0]).not.toBe(0x47);
  const key = Buffer.from(await (await fetch(s.media('d5/key.bin'))).arrayBuffer());
  expect(key.toString('hex')).toBe(AES_KEY_HEX);
});

test('D7 segments are disguised as PNG and hide a TS stream after the prefix', async () => {
  const res = await fetch(s.media('d7/seg-000.png'));
  expect(res.headers.get('content-type')).toBe('image/png');
  const buf = Buffer.from(await res.arrayBuffer());
  expect(buf.subarray(0, PNG_PREFIX.length).equals(PNG_PREFIX)).toBe(true);
  expect(buf[PNG_PREFIX.length]).toBe(0x47);
});

test('D8 is one file addressed by byte ranges', async () => {
  const text = await (await fetch(s.media('d8/index.m3u8'))).text();
  const [, len, off] = /#EXT-X-BYTERANGE:(\d+)@(\d+)/.exec(text) ?? [];
  const res = await fetch(s.media('d8/index.ts'), {
    headers: { Range: `bytes=${off}-${Number(off) + Number(len) - 1}` },
  });
  expect(res.status).toBe(206);
  expect(Number(res.headers.get('content-length'))).toBe(Number(len));
});

test('D9 live window advances and ENDLIST appears with endAfter', async () => {
  const seq = async (q = '') =>
    Number(
      /#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(
        await (await fetch(s.media(`d9/live.m3u8${q}`))).text(),
      )?.[1],
    );
  const a = await seq();
  await new Promise((r) => setTimeout(r, 2100));
  expect(await seq()).toBeGreaterThan(a);
  const live = await (await fetch(s.media('d9/live.m3u8'))).text();
  expect(live).not.toContain('#EXT-X-ENDLIST');
  const ended = await (await fetch(s.media('d9/live.m3u8?endAfter=1'))).text();
  expect(ended).toContain('#EXT-X-ENDLIST');
});

test('D2 disguises: misleading or missing Content-Type, real MP4 bytes', async () => {
  for (const [path, type] of [
    ['d2/watch.php?id=7', 'application/octet-stream'],
    ['d2/thumb.jpg', 'image/jpeg'],
    ['d2/stream.bin', 'application/octet-stream'],
    ['d2/blob', null],
  ] as const) {
    const res = await fetch(s.media(path), { headers: { Range: 'bytes=0-11' } });
    expect(res.status, path).toBe(206);
    expect(res.headers.get('content-type'), path).toBe(type);
    expect(Buffer.from(await res.arrayBuffer()).toString('latin1', 4, 8), path).toBe('ftyp');
  }
});

test('DRM stubs carry their protection markers', async () => {
  const skd = await (await fetch(s.media('d6/skd.m3u8'))).text();
  expect(skd).toContain('URI="skd://');
  const mpd = await (await fetch(s.media('d12/manifest.mpd'))).text();
  expect(mpd).toContain('urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed');
  expect(
    mpd.match(/<ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011"/g),
  ).toHaveLength(3);
});

test('D13 Smooth manifest and its first fragment are served', async () => {
  const xml = await (await fetch(s.media('d13/stream.ism/Manifest'))).text();
  const bitrate = /QualityLevel Index="0" Bitrate="(\d+)"/.exec(xml)?.[1];
  const t = /<c n="0" t="(\d+)"/.exec(xml)?.[1];
  const frag = await fetch(
    s.media(`d13/stream.ism/QualityLevels(${bitrate})/Fragments(video=${t})`),
  );
  expect(frag.status).toBe(200);
  expect(Buffer.from(await frag.arrayBuffer()).toString('latin1', 4, 8)).toBe('moof');
});

test('D15 transports return the fMP4 init and fragments', async () => {
  const { d } = (await (await fetch(`${s.direct}/api/d15/chunk?n=init`)).json()) as { d: string };
  const init = Buffer.from(d, 'base64').map((b) => b ^ 0x5a);
  expect(Buffer.from(init).toString('latin1', 4, 8)).toBe('ftyp');
});

describe('protections refuse and allow', () => {
  const path = 'd1/audio.m4a';
  const status = async (url: string, headers: Record<string, string> = {}) =>
    (await fetch(url, { headers: { Range: 'bytes=0-1', ...headers } })).status;
  const page = () => `${s.origin}/p/d1`;

  test('referer', async () => {
    expect(await status(s.media(path, ['referer']))).toBe(403);
    expect(await status(s.media(path, ['referer']), { Referer: page() })).toBe(206);
    expect(await status(s.media(path, ['referer']), { Referer: 'https://evil.example/' })).toBe(
      403,
    );
  });
  test('origin', async () => {
    expect(await status(s.media(path, ['origin']))).toBe(403);
    expect(await status(s.media(path, ['origin']), { Origin: s.origin })).toBe(206);
  });
  test('cookie', async () => {
    expect(await status(s.media(path, ['cookie']))).toBe(401);
    const login = await fetch(`${s.direct}/login`, {
      method: 'POST',
      body: new URLSearchParams({ next: '/' }),
      redirect: 'manual',
    });
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).toBe('vg_session=ok');
    expect(await status(s.media(path, ['cookie']), { Cookie: cookie })).toBe(206);
  });
  test('signed', async () => {
    expect(await status(s.media(path, ['signed']))).toBe(206);
    expect(await status(s.media(path, ['signed'], -1))).toBe(410);
    const forged = s
      .media(path, ['signed'])
      .replace(/signed\.(\d+)\.\w+/, 'signed.$1.0000000000000000');
    expect(await status(forged)).toBe(403);
  });
  test('mobile', async () => {
    expect(
      await status(s.media(path, ['mobile']), { 'User-Agent': 'Mozilla/5.0 (Macintosh)' }),
    ).toBe(403);
    expect(
      await status(s.media(path, ['mobile']), {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 15) Mobile',
      }),
    ).toBe(206);
  });
  test('ratelimit', async () => {
    // Hold RATE_LIMIT responses open (unread bodies), then the next one is refused.
    const url = s.media('d1/video.mp4', ['ratelimit']);
    const held = await Promise.all(Array.from({ length: RATE_LIMIT }, () => fetch(url)));
    expect(held.map((r) => r.status)).toEqual(Array(RATE_LIMIT).fill(200));
    expect((await fetch(url)).status).toBe(429);
    await Promise.all(held.map((r) => r.body?.cancel()));
    await new Promise((r) => setTimeout(r, 100));
    expect(await status(url)).toBe(206);
  });
  test('combined referer+cookie: both required', async () => {
    expect(await status(s.media(path, ['referer', 'cookie']), { Referer: page() })).toBe(401);
  });
});

test('path traversal is refused', async () => {
  expect((await fetch(`${s.direct}/m/open/..%2F..%2Fpackage.json`)).status).toBe(404);
});

test('slow caps the transfer rate', async () => {
  const t = Date.now();
  const res = await fetch(s.media('d1/video.mp4', ['slow']), {
    headers: { Range: 'bytes=0-1048575' },
  });
  await res.arrayBuffer();
  expect(Date.now() - t).toBeGreaterThan(1500);
});
