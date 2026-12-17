// Plan 184 (owner 2026-12-03): his bar showed the film held up to 1:56, an EMPTY gap, and a stretch
// further on — and from then on the player hammered that far stretch: his log has 334 windows in 5 s
// and 1849 appends while the bar never moved. A window that ends where the film cannot continue (or
// where a lookup for the next keyframe fails) made the loop ask for the same place for ever.
//
// This harness gives the loop exactly that: a film whose VIDEO ends at 20 s while its length says
// 60 s (a mirrored file with a broken tail). There is no keyframe after 20 to start at, so a loader
// that keeps asking re-appends the same 20 s of film and drops the picture, over and over. The
// window count is the proof: it must stay bounded, and the held film must stay whole.
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  window.player = vidplayer.createPlayer(document.getElementById('host'),
    { url: '/film.mp4', kind: 'file' }, { prefetch: { seconds: 30 }, testId: 'vp' });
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

test('184: a film that ends early is not asked for again and again', async ({ context }) => {
  test.setTimeout(300_000);
  const dir = mkdtempSync(join(tmpdir(), 'film184-'));
  film = join(dir, 'film.mp4');
  // 60 s encoded, with 20 s-40 s SELECTED OUT and the timestamps left alone: the film's own timeline
  // jumps from 20 s to 40 s, exactly the shape his bar showed (held film, a hole, film beyond it).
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
      'testsrc2=size=640x360:rate=25:duration=60',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=60',
      // The picture stops at 20 s, the sound runs to 60: a film whose length (60 s) is past the last
      // frame it has, so there is no keyframe left to start a window at.
      '-fps_mode',
      'passthrough',
      '-vf',
      "select='lte(t,20)'",
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-b:v',
      '900k',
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
    page.on('pageerror', (e) => console.log('184 pageerror:', String(e)));
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    await page.evaluate(() => {
      const w = window as unknown as { player: { video: HTMLVideoElement } };
      const v = w.player.video;
      v.muted = true;
      void v.play().catch(() => {});
    });
    const state = () =>
      page.evaluate(() => {
        const w = window as unknown as { player: { video: HTMLVideoElement } };
        const v = w.player.video;
        const out: string[] = [];
        for (let i = 0; i < v.buffered.length; i++)
          out.push(`${v.buffered.start(i).toFixed(1)}-${v.buffered.end(i).toFixed(1)}`);
        return {
          t: v.currentTime,
          dur: Number.isFinite(v.duration) ? v.duration : null,
          ready: v.readyState,
          err: v.error ? `${v.error.code}:${v.error.message}` : undefined,
          why: v.dataset.plainWhy,
          plainErr: v.dataset.plainError,
          ranges: out,
          pieces: Number(v.dataset.plainPieces ?? 0),
          appends: Number(v.dataset.plainAppends ?? 0),
          trims: Number(v.dataset.plainTrims ?? 0),
          win: v.dataset.plainWindow,
        };
      });
    // The film's picture ends at 20 s; the loader must hand over all of it. A window that waits for
    // a picture that will never come stops here for good (0.6.13: the bar stops at 18 and the film
    // locks with sound still in the file).
    let covering = false;
    for (let i = 0; i < 200; i++) {
      const s = await state();
      if (i % 25 === 0) console.log(`184 wait: ${JSON.stringify(s)}`);
      if (s.ranges.some((r) => Number(r.split('-')[1]) >= 19.9)) {
        covering = true;
        break;
      }
      await page.waitForTimeout(200);
    }
    expect(covering, 'the film never reached the end of its picture (20 s)').toBe(true);
    const atHole = await state();
    // Let it sit on the hole: a loader that chases it opens hundreds of windows here.
    await page.waitForTimeout(8000);
    const now = await state();
    console.log(
      `184: at the end ${atHole.pieces} windows (t ${atHole.t.toFixed(1)}, ${atHole.ranges.join(' | ')}); ` +
        `8 s later ${now.pieces} windows, ${now.appends} appends, ${now.trims} trims ` +
        `(t ${now.t.toFixed(1)}, ${now.ranges.join(' | ')}), last ${now.win}`,
    );
    expect(
      now.pieces,
      `the loader chased a hole it cannot fill: ${now.pieces} windows`,
    ).toBeLessThan(25);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
