// Plan 183 (owner 2026-12-02): after a start or a jump the bar's blue stays EMPTY for seconds and
// then the film lands in one lump. His log named the shape: 9 s between `seeking` and the new
// window's first append, 16.3 s of playback dead. The cause is that `runPiece` read the far key's
// own BYTES (a whole look-ahead away) before it could mux anything. This harness proves the
// ordering: after a seek into unloaded film, no byte of the window's far end may be fetched before
// the first fragment of that window reaches the buffer.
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
/** Every ranged read the player made, so the window's opening order can be judged. */
let reads: { at: number; start: number; end: number }[] = [];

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
    { url: '/film.mp4', kind: 'file' }, { prefetch: { seconds: 60 }, testId: 'vp' });
  // What the buffer covers, and the window's own timings, every 50 ms: the bar cannot say WHEN a
  // range appeared.
  window.__marks = [];
  const v = window.player.video;
  setInterval(() => {
    const rs = [];
    for (let i = 0; i < v.buffered.length; i++) rs.push([v.buffered.start(i), v.buffered.end(i)]);
    window.__marks.push({
      at: Date.now(),
      t: v.currentTime,
      rs,
      look: v.dataset.plainLook,
      first: v.dataset.plainFirst,
      pieces: v.dataset.plainPieces,
      appends: v.dataset.plainAppends,
      win: v.dataset.plainWindow,
    });
  }, 50);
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
      reads.push({ at: Date.now(), start, end });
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

test('183: a window appends before it reads its far end', async ({ context }) => {
  test.setTimeout(300_000);
  const dir = mkdtempSync(join(tmpdir(), 'film183-'));
  film = join(dir, 'film.mp4');
  // 300 s, 720p, a keyframe every 6 s: a window of the extension's own 60 s look-ahead ends three
  // keyframes beyond the film's own bitrate, so the far read is megabytes away from the start read.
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
  reads = [];
  await serve();
  try {
    const page = await context.newPage();
    await page.bringToFront();
    page.on('pageerror', (e) => console.log('183 pageerror:', String(e)));
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    // Hold the film still and let the loader top the buffer up to its 60 s cap, so the reads that
    // follow the seek are the new window's own and nothing else.
    await page.evaluate(() => {
      const w = window as unknown as { player: { video: HTMLVideoElement } };
      const v = w.player.video;
      v.muted = true;
      v.pause();
      v.currentTime = 0;
    });
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const w = window as unknown as { player: { video: HTMLVideoElement } };
            const v = w.player.video;
            let end = 0;
            for (let i = 0; i < v.buffered.length; i++)
              if (v.buffered.start(i) <= 0.5) end = Math.max(end, v.buffered.end(i));
            return end;
          }),
        { timeout: 120_000 },
      )
      .toBeGreaterThan(55);
    // Let the loader's own window finish before the seek, so nothing in flight muddies the reads.
    await page.waitForTimeout(1200);

    const size = statSync(film).size;
    // Jump into film nothing holds: the loader must start a fresh window there.
    const mark = await page.evaluate(() => {
      const w = window as unknown as {
        player: { video: HTMLVideoElement };
        __tSeek: number;
        __marks: unknown[];
      };
      w.__tSeek = Date.now();
      w.__marks = [];
      w.player.video.currentTime = 200;
      return w.__tSeek;
    });
    const covered = () =>
      page.evaluate(() => {
        const w = window as unknown as {
          __marks: { at: number; rs: number[][] }[];
        };
        const m = w.__marks.find((x) =>
          x.rs.some((r) => (r[0] ?? 0) <= 200.5 && (r[1] ?? 0) > 200.5),
        );
        return m ? m.at : 0;
      });
    await expect.poll(covered, { timeout: 60_000, intervals: [50] }).not.toBe(0);
    const head = await covered();

    const seen = reads.filter((r) => r.at >= mark && r.at <= head);
    const seekRead = seen[0]?.start ?? 0;
    const far = seen.filter((r) => r.start > seekRead + 4_000_000);
    const dead = head - mark;
    const data = await page.evaluate(() => {
      const w = window as unknown as { player: { video: HTMLVideoElement } };
      const d = w.player.video.dataset;
      return { look: d.plainLook, first: d.plainFirst, win: d.plainWindow };
    });
    console.log(
      `183: dead ${dead} ms, ${seen.length} reads before the first append, far reads ${far.length}, ` +
        `opening reads ${data.look} ms, first fragment ${data.first} ms, window ${data.win}, size ${size}`,
      JSON.stringify(seen.slice(0, 6)),
    );
    // The fix: the window's far keyframe is asked for by TIMESTAMP only, so its bytes are never
    // fetched before the film starts reaching the buffer.
    expect(far, `reads before the first append jumped ahead: ${JSON.stringify(far)}`).toEqual([]);
    // And the film does reach the buffer: the dead stretch is seconds, not the minutes an idle
    // loader would take.
    expect(dead).toBeLessThan(5000);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
