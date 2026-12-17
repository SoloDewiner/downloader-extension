// Plan 177/178 (owner 2026-11-20): the picture still freezes for seconds while the sound plays,
// on the build that carries 0.6.6. The 177b harness only loads a 60 s film, so the buffer fills
// and the loop stops — his real film is 24 minutes and the loop tops the buffer up every few
// seconds, which is where the freeze lives. This one plays a long-GOP film past its look-ahead
// and reports every stretch where the sound moved and the picture did not.
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';

const require = createRequire(import.meta.url);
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
    { prefetch: { seconds: 60 }, testId: 'vp' });
</script>`);
      return;
    }
    const file =
      url === '/film.mp4'
        ? film
        : join(VP, url === '/vp.js' ? 'dist/vidplayer.iife.js' : 'dist/vidplayer.css');
    if (!existsSync(file)) {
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
  p: number;
  s: number;
  w: string;
  vis: boolean;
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
        p: Number(v.dataset.plainPieces ?? 0),
        s: Number(v.dataset.plainSkipped ?? 0),
        w: v.dataset.plainWindow ?? '',
        vis: document.visibilityState === 'visible',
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
      // A seek moves `t` by seconds in one sample; that is not the sound playing on.
      const sound = b.t - a.t > 0.05 && b.t - a.t < 0.5;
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
    // Windows asked for between two samples, so a runaway loop shows as a spike.
    const bursts: { at: number; n: number; grown: number }[] = [];
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1] as Row;
      const b = rows[i] as Row;
      const n = b.p - a.p;
      const end = (r: Row) =>
        Number((r.b.split(',').filter(Boolean).at(-1) ?? '0-0').split('-')[1]);
      if (n >= 3) bursts.push({ at: a.t, n, grown: Math.round((end(b) - end(a)) * 10) / 10 });
    }
    // Windows whose film started before the place they were asked for: held film appended twice.
    const overlaps: string[] = [];
    let seen = '';
    for (const r of rows) {
      if (!r.w || r.w === seen) continue;
      seen = r.w;
      const [asked, start] = r.w.split(':').map(Number);
      if (asked !== undefined && start !== undefined && Math.abs(asked - start) > 0.06)
        overlaps.push(r.w);
    }
    return {
      freezes,
      bursts,
      overlaps,
      t: v.currentTime,
      appends: w.__appends,
      data: JSON.stringify({ ...v.dataset }),
      tail: rows.filter((_, i) => i % 5 === 0).map((r) => `${r.t}|${r.p}|${r.a}|${r.b}|${r.rs}`),
    };
  });

test('180: a long film plays past its look-ahead with the picture never holding', async ({
  context,
}) => {
  test.setTimeout(600_000);
  const dir = mkdtempSync(join(tmpdir(), 'film180-'));
  film = join(dir, 'film.mp4');
  // 300 s, 720p, a keyframe every 6 s: the film is far longer than the 60 s look-ahead, so the
  // loader keeps topping the buffer up for the whole run, exactly as it does on his 24-min film.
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
      'testsrc2=size=1280x720:rate=25:duration=300',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=300',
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
    page.on('pageerror', (e) => console.log('180 pageerror:', String(e)));
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    await page.waitForSelector('video', { state: 'attached', timeout: 20_000 });
    await probe(page);
    // His own gesture (owner 2026-11-19): step forward by hand inside the stretch the bar already
    // paints as loaded, a few times, the way he watches a film.
    await page.waitForTimeout(25_000);
    for (let i = 0; i < 5; i++) {
      await page.evaluate(() => {
        const v = document.querySelector('video') as HTMLVideoElement;
        v.currentTime = Math.min(v.currentTime + 10, v.duration - 10);
      });
      await page.waitForTimeout(6000);
    }
    await page.waitForTimeout(15_000);
    const after = await report(page);
    const state = JSON.parse(after.data) as Record<string, string>;
    console.log(
      '180 played to',
      after.t.toFixed(1),
      's; windows',
      state.plainPieces,
      'appends',
      state.plainAppends,
      'skipped',
      state.plainSkipped,
      'freezes',
      JSON.stringify(after.freezes),
      'bursts',
      JSON.stringify(after.bursts),
      'overlaps',
      JSON.stringify(after.overlaps),
    );
    expect(after.t, 'the film plays').toBeGreaterThan(45);
    expect(after.freezes, 'the picture never holds while the sound plays').toEqual([]);
    expect(after.overlaps, 'no window starts before the place it was asked for').toEqual([]);
    expect(after.bursts, 'the loop never asks for windows faster than the film grows').toEqual([]);
  } finally {
    server.close();
  }
});
