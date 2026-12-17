/// <reference types="chrome" />
// Plans 172-178 (owner 2026-11-17/18): ONE loading model. A plain MP4 is owned by the player
// (vidplayer ≥ 0.6, fragmented MP4 over a MediaSource), so the blue on the bar is exactly what is
// held: one contiguous stretch growing from the playhead, a jump inside it is instant (and plays
// with the link cut), a jump far away starts a new held stretch beside the old one, and the loader
// never shows over a place that is held.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { call, openPlayer } from './helpers.ts';

type St = {
  t: number;
  d: number;
  rs: number;
  ns: number;
  ranges: string[];
  here: number;
  far: number;
  bars: number;
  pieces: number;
  loader: boolean;
  why?: string;
  data?: string;
};

const read = (p: Page) =>
  p.evaluate<St>(() => {
    const v = document.querySelector('video') as HTMLVideoElement | null;
    const parts: string[] = [];
    if (v)
      for (let i = 0; i < v.buffered.length; i++)
        parts.push(`${v.buffered.start(i).toFixed(2)}-${v.buffered.end(i).toFixed(2)}`);
    const l = document.querySelector('[data-testid="player-load-percent"]') as HTMLElement | null;
    return {
      t: v ? Math.round(v.currentTime * 100) / 100 : 0,
      d: v && Number.isFinite(v.duration) ? Math.round(v.duration * 100) / 100 : 0,
      rs: v?.readyState ?? 0,
      ns: v?.networkState ?? 0,
      ranges: parts,
      here: document.querySelectorAll('.vp-seek-range-here').length,
      far: document.querySelectorAll('.vp-seek-range-far').length,
      bars: document.querySelectorAll('.vp-seek-range').length,
      pieces: Number(v?.dataset.plainPieces ?? 0),
      why: v?.dataset.plainWhy,
      data: v ? JSON.stringify({ ...v.dataset }) : '',
      loader: !!l && !l.hidden,
    };
  });

test('179: the player owns a plain MP4 — blue is what is held, and it plays with the link cut', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.setTimeout(180_000);
  await call(context, extensionId, 'settings.update', { playback: { prefetch: 60 } });
  const { player } = await openPlayer(
    { context, extensionId, serviceWorker, fixtures },
    'd1',
    'd1/video.mp4',
  );
  await player.waitForSelector('video', { timeout: 60_000 });
  await player.waitForTimeout(2000);
  console.log('179 state', JSON.stringify(await read(player)));
  // The engine, not the browser, is loading the film.
  await expect
    .poll(async () => (await read(player)).pieces, { timeout: 60_000, intervals: [500] })
    .toBeGreaterThanOrEqual(1);
  // One contiguous stretch that starts where the film starts: the fetch grows from the playhead.
  await expect
    .poll(
      async () => {
        const s = await read(player);
        return s.ranges.length === 1 ? Number(s.ranges[0]?.split('-')[1]) : 0;
      },
      { timeout: 60_000, intervals: [500] },
    )
    .toBeGreaterThan(10);
  const first = await read(player);
  console.log('179 held', JSON.stringify(first));
  expect(first.ranges.length, 'one stretch, growing from the playhead').toBe(1);
  expect(Number(first.ranges[0]?.split('-')[0]), 'held from the start').toBeLessThanOrEqual(0.5);

  // The bar paints the held stretch, not more: played + the two weights are its own segments.
  await expect
    .poll(async () => (await read(player)).bars, { timeout: 20_000, intervals: [250] })
    .toBeGreaterThanOrEqual(1);

  // Play a moment, then jump inside the held stretch: instant, no loader.
  await player.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement;
    void v.play().catch(() => {});
  });
  await expect
    .poll(async () => (await read(player)).t, { timeout: 30_000, intervals: [250] })
    .toBeGreaterThan(1);
  const held = await read(player);
  const edge = Number(held.ranges[0]?.split('-')[1]);
  await player.evaluate(
    (t) => {
      const v = document.querySelector('video') as HTMLVideoElement | null;
      if (v) v.currentTime = t;
    },
    Math.min(edge - 1.5, 8),
  );
  await player.waitForTimeout(700);
  const jumped = await read(player);
  console.log('179 jump inside held', JSON.stringify(jumped));
  expect(jumped.loader, 'no loader over a place that is held').toBe(false);
  expect(jumped.rs, 'the picture is there').toBeGreaterThanOrEqual(3);

  // Cut the link: a jump inside the held stretch must still play.
  const cdp = await context.newCDPSession(player);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  const before = (await read(player)).t;
  await player.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement | null;
    if (!v) return;
    v.currentTime = 2;
    void v.play().catch(() => {});
  });
  await player.waitForTimeout(1500);
  const offline = await read(player);
  console.log('179 offline jump', JSON.stringify(offline));
  expect(offline.rs, 'plays offline from held data').toBeGreaterThanOrEqual(3);
  expect(offline.t, 'the film moves').not.toBe(before);
  expect(offline.loader, 'no loader with the link cut over held data').toBe(false);

  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await player.close();
});
