// Plan 177 (owner 2026-11-19): a plain MP4 (animeheaven) freezes the picture for seconds while
// the sound keeps playing, worst after a manual seek, on data the bar paints as loaded.
// This harness plays a long-GOP 720p film with vidplayer's own plain engine, seeks inside data it
// already holds, and reports every stretch where the sound moved and the picture did not.
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

const require = createRequire(import.meta.url);
// vidplayer's own bundle: dist/index.js → the package root the iife and stylesheet sit in.
const VP = join(require.resolve('vidplayer'), '..', '..');

let server: Server;
let base = '';
let film = '';

function serve(): Promise<void> {
  server = createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0] as string;
    if (url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><meta charset=utf8>
<link rel=stylesheet href="/vp.css">
<div id=host></div>
<script src="/vp.js"></script>
<script>
  window.player = vidplayer.createPlayer(document.getElementById('host'), { url: '/film.mp4', kind: 'file' },
    { prefetch: { seconds: 21 }, testId: 'vp' });
</script>`);
      return;
    }
    const file =
      url === '/film.mp4'
        ? film
        : join(VP, url === '/vp.js' ? 'dist/vidplayer.iife.js' : 'dist/vidplayer.css');
    if (!existsSync(file)) {
      console.log('177b missing', file);
      res.writeHead(404).end('no ' + url);
      return;
    }
    const size = statSync(file).size;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (range && url === '/film.mp4') {
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      res.writeHead(206, {
        'content-type': 'video/mp4',
        'accept-ranges': 'bytes',
        'content-range': `bytes ${start}-${end}/${size}`,
        'content-length': String(end - start + 1),
        'access-control-allow-origin': '*',
      });
      createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, {
      'content-type': url.endsWith('.css')
        ? 'text/css'
        : url.endsWith('.js')
          ? 'text/javascript'
          : 'video/mp4',
    });
    createReadStream(file).pipe(res);
  });
  return new Promise((r) =>
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      r();
    }),
  );
}

type Row = {
  t: number;
  f: number;
  d: number;
  rs: number;
  b: string;
  a: number;
  vis: boolean;
  dur: number;
};

const probe = (p: Page) =>
  p.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement;
    const rows: Row[] = [];
    let presented = 0;
    // biome-ignore lint/suspicious/noExplicitAny: test probe
    const w = window as any;
    const tick = () => {
      presented++;
      v.requestVideoFrameCallback(tick);
    };
    v.requestVideoFrameCallback(tick);
    if (!w.__appends) {
      w.__appends = 0;
      const orig = SourceBuffer.prototype.appendBuffer;
      SourceBuffer.prototype.appendBuffer = function (this: SourceBuffer, data: BufferSource) {
        w.__appends++;
        return orig.call(this, data);
      };
    }
    w.__rows = rows;
    w.__timer = setInterval(() => {
      const parts: string[] = [];
      for (let i = 0; i < v.buffered.length; i++)
        parts.push(`${v.buffered.start(i).toFixed(2)}-${v.buffered.end(i).toFixed(2)}`);
      rows.push({
        t: Math.round(v.currentTime * 1000) / 1000,
        f: presented,
        d: v.getVideoPlaybackQuality().totalVideoFrames,
        rs: v.readyState,
        b: parts.join(','),
        a: w.__appends,
        vis: document.visibilityState === 'visible',
        dur: v.duration,
      });
    }, 200);
  });

const report = (p: Page) =>
  p.evaluate(() => {
    // biome-ignore lint/suspicious/noExplicitAny: test probe
    const w = window as any;
    const v = document.querySelector('video') as HTMLVideoElement;
    clearInterval(w.__timer);
    const rows = w.__rows as Row[];
    const freezes: { at: number; for: number; rs: number; b: string }[] = [];
    let s = -1;
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1] as Row;
      const b = rows[i] as Row;
      const held = b.f === a.f && b.d === a.d && a.vis && b.vis;
      const sound = b.t - a.t > 0.05;
      if (held && sound && s < 0) s = i;
      if (s >= 0 && (!(held && sound) || i === rows.length - 1)) {
        const from = rows[s - 1] as Row;
        const to = rows[i] as Row;
        if (to.t - from.t > 0.4)
          freezes.push({
            at: from.t,
            for: Math.round((to.t - from.t) * 10) / 10,
            rs: from.rs,
            b: from.b,
          });
        s = -1;
      }
    }
    return {
      freezes,
      t: v.currentTime,
      appends: w.__appends,
      data: JSON.stringify({ ...v.dataset }),
      rows: rows.filter((_, i) => i % 10 === 0),
    };
  });

test('177b: a plain film is loaded once, and a seek inside it never re-appends held film', async ({
  context,
}) => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'film177-'));
  film = join(dir, 'film.mp4');
  // A 60 s 720p film cut at a 6 s keyframe interval, the way an anime file is cut — not the
  // fixture's 2 s: a window has to start up to 6 s before the place it was asked for.
  execFileSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=25:duration=60',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=60',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-b:v',
      '1500k',
      '-g',
      '150',
      '-keyint_min',
      '150',
      '-sc_threshold',
      '0',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      film,
    ],
    { stdio: 'inherit' },
  );
  await serve();
  try {
    const page = await context.newPage();
    await page.bringToFront();
    page.on('pageerror', (e) => console.log('177b pageerror:', String(e)));
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    await page.waitForSelector('video', { state: 'attached', timeout: 20_000 });
    await probe(page);
    await page.waitForTimeout(10_000);
    const before = await report(page);
    console.log(
      '177b loaded',
      JSON.stringify(before.data),
      JSON.stringify(before.rows.slice(0, 3)),
    );
    // The engine loads the film once: four or so windows, no hole. A fragment carries 0.5 s (plan
    // 178), so a 60 s film is ~120 of them; before plan 177 the loop ran a window every third of a
    // second and appended 345 times, most of it held film.
    const state = JSON.parse(before.data) as Record<string, string>;
    expect(Number(state.plainPieces), 'windows asked for').toBeLessThanOrEqual(8);
    expect(Number(state.plainAppends), 'fragments appended').toBeLessThanOrEqual(150);
    const ranges = (before.rows.at(-1)?.b ?? '').split(',').filter(Boolean);
    expect(ranges.length, 'one held stretch, no hole').toBe(1);
    expect(Number(ranges[0]?.split('-')[1]), 'a real look-ahead').toBeGreaterThan(24);

    // His own gesture: jump back inside the stretch the bar already paints as loaded.
    const at = await page.evaluate(() => {
      const v = document.querySelector('video') as HTMLVideoElement;
      v.currentTime = 3;
      return v.currentTime;
    });
    expect(at).toBe(3);
    await page.waitForTimeout(4000);
    const after = await page.evaluate(() => {
      const v = document.querySelector('video') as HTMLVideoElement;
      const parts: string[] = [];
      for (let i = 0; i < v.buffered.length; i++)
        parts.push(`${v.buffered.start(i).toFixed(2)}-${v.buffered.end(i).toFixed(2)}`);
      return { t: v.currentTime, ranges: parts, data: JSON.stringify({ ...v.dataset }) };
    });
    console.log('177b after seek', JSON.stringify(after));
    // It plays on from where he jumped, out of film it already held.
    expect(after.t, 'the film plays from the jumped place').toBeGreaterThan(4);
    expect(after.ranges.length, 'still one stretch').toBe(1);
    expect(
      Number(JSON.parse(after.data).plainPieces),
      'no window ran for the jump back',
    ).toBeLessThanOrEqual(10);
  } finally {
    server.close();
  }
});
