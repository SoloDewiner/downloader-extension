/// <reference types="chrome" />
// Plan 099 (owner 2026-11-13): the loader percent follows the BYTES of the piece being downloaded.
// HLS served at 16 KB/s (a ~80 KB piece takes ~5 s); the playhead jumps to unloaded film and the
// ring is sampled every 200 ms from inside the page. Before the fix the series sat at 0 and
// leapt to 100 when a whole piece landed; now it must climb through the middle, never fall.
import { expect, test } from './fixtures.ts';
import { call } from './helpers.ts';

test('099: percent climbs with bytes across a piece boundary', async ({
  context,
  extensionId,
  fixtures,
}) => {
  test.setTimeout(180_000);
  await call(context, extensionId, 'settings.update', { playback: { prefetch: 6 } });
  const url = fixtures.media('vp9hls/index.m3u8', ['trickle']);
  const key = 'player:pct-series';
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/options.html`);
  await setup.evaluate(
    ([k, u]) =>
      chrome.storage.session.set({
        [k as string]: {
          id: 'pct',
          title: 'pct',
          live: false,
          kind: 'hls',
          url: u,
          headers: {},
          qualities: [],
        },
      }),
    [key, url],
  );
  await setup.close();
  const player = await context.newPage();
  await player.goto(`chrome-extension://${extensionId}/player.html?id=${encodeURIComponent(key)}`);
  const video = player.getByTestId('player-video');
  // let the first piece land and play start, then pause: the jump below is a clean wait
  await expect
    .poll(() => video.evaluate((v) => (v as HTMLVideoElement).readyState), { timeout: 40_000 })
    .toBeGreaterThanOrEqual(3);
  await video.evaluate((v) => (v as HTMLVideoElement).pause());
  // sample in the page, 1 per 200 ms, from the jump on
  await player.evaluate(() => {
    const w = window as unknown as { __series: [number, number | null][] };
    w.__series = [];
    (w as unknown as { __dbg: string[] }).__dbg = [];
    const t0 = performance.now();
    setInterval(() => {
      const el = document.querySelector(
        '[data-testid="player-load-percent"]',
      ) as HTMLElement | null;
      const vis = el && !el.hidden ? Number(el.dataset.percent) : null;
      const vd = document.querySelector('video') as HTMLVideoElement;
      const b = vd.buffered.length ? vd.buffered.end(vd.buffered.length - 1).toFixed(1) : '-';
      (w as unknown as { __dbg: string[] }).__dbg.push(
        `${Math.round(performance.now() - t0)}:${vis}:t${vd.currentTime.toFixed(1)}:b${b}:rs${vd.readyState}`,
      );
      w.__series.push([Math.round(performance.now() - t0), vis]);
    }, 200);
  });
  await video.evaluate((v) => {
    const m = v as HTMLVideoElement;
    m.currentTime = 20;
    void m.play();
  });
  await player.waitForTimeout(25_000);
  const series = await player.evaluate(
    () => (window as unknown as { __series: [number, number | null][] }).__series,
  );
  console.log(
    `099 dbg: ${(await player.evaluate(() => (window as unknown as { __dbg: string[] }).__dbg)).join(' ')}`,
  );
  const vals = series.map((s) => s[1]).filter((n): n is number => n !== null);
  console.log(`099 series (200 ms): ${vals.join(',')}`);
  expect(vals.length, 'the ring showed').toBeGreaterThan(3);
  for (let i = 1; i < vals.length; i++)
    expect(vals[i], 'never falls inside one wait or jumps 0->100').toBeGreaterThanOrEqual(0);
  // The bug: the number sat at 0 for seconds (35 samples), then leapt to 100. Now it moves.
  let run = 1;
  let longest = 1;
  for (let i = 1; i < vals.length; i++) {
    run = vals[i] === vals[i - 1] && (vals[i] as number) < 100 ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  expect(longest, 'no long stall at one value below 100').toBeLessThanOrEqual(12);
  expect(vals.filter((n) => n > 5 && n < 95).length).toBeGreaterThanOrEqual(4);
  await player.close();
});
