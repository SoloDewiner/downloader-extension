/// <reference types="chrome" />
// Plan 172/173 (owner 2026-11-17): the blue bar must mean "the film plays from here", and a hole
// between two loaded parts must be filled instead of skipped or waited on. This spec makes a hole
// on purpose (jump far ahead on a slow link, jump back), then plays into it.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { call, openPlayer } from './helpers.ts';

type St = {
  t: number;
  rs: number;
  ns: number;
  ranges: string;
  here: number;
  far: number;
  holes: number;
};

const read = (p: Page) =>
  p.evaluate<St>(() => {
    const v = document.querySelector('video') as HTMLVideoElement | null;
    if (!v) return { t: 0, rs: 0, ns: 0, ranges: '', here: 0, far: 0, holes: 0 };
    const parts: string[] = [];
    for (let i = 0; i < v.buffered.length; i++)
      parts.push(`${v.buffered.start(i).toFixed(2)}-${v.buffered.end(i).toFixed(2)}`);
    return {
      t: Math.round(v.currentTime * 100) / 100,
      rs: v.readyState,
      ns: v.networkState,
      ranges: parts.join(' '),
      here: document.querySelectorAll('.vp-seek-range-here').length,
      far: document.querySelectorAll('.vp-seek-range-far').length,
      holes: Number(v.dataset.holefills ?? 0),
    };
  });

test('172: the bar marks the playhead stretch solidly, islands faint, and a hole is filled', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.setTimeout(240_000);
  await call(context, extensionId, 'settings.update', { playback: { prefetch: 300 } });
  const { player } = await openPlayer(
    { context, extensionId, serviceWorker, fixtures },
    'd1',
    'd1/video.webm',
  );
  const cdp = await context.newCDPSession(player);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 40,
    downloadThroughput: 16 * 1024,
    uploadThroughput: -1,
  });
  await player.waitForSelector('video', { timeout: 60_000 });
  await expect
    .poll(async () => (await read(player)).rs, { timeout: 120_000 })
    .toBeGreaterThanOrEqual(3);
  await player.evaluate(() => {
    void (document.querySelector('video') as HTMLVideoElement).play().catch(() => {});
  });
  await expect.poll(async () => (await read(player)).t, { timeout: 60_000 }).toBeGreaterThan(1);

  // A hole on purpose: a far jump leaves what was loaded behind, then come back and play into it.
  await player.evaluate(() => {
    (document.querySelector('video') as HTMLVideoElement).currentTime = 15;
  });
  // Wait for the island to really exist: with one range there is no hole to test.
  await expect
    .poll(async () => (await read(player)).ranges.split(' ').length, {
      timeout: 90_000,
      intervals: [500],
    })
    .toBeGreaterThanOrEqual(2);
  await player.evaluate(() => {
    (document.querySelector('video') as HTMLVideoElement).currentTime = 2;
  });
  await player.waitForTimeout(1000);
  const made = await read(player);
  console.log('172c after the hole was made', JSON.stringify(made));
  expect(made.ranges.split(' ').length, 'no hole was made').toBeGreaterThanOrEqual(2);

  // One part holds the playhead (solid), the other is an island (faint). The draw follows a seek
  // frame by frame, so wait for the bar to settle on the new playhead instead of sampling once.
  await expect
    .poll(async () => (await read(player)).here, { timeout: 20_000, intervals: [250] })
    .toBeGreaterThanOrEqual(1);
  const settled = await read(player);
  console.log('172c bar settled', JSON.stringify(settled));
  expect(settled.far, 'the island is painted like the playhead stretch').toBeGreaterThanOrEqual(1);

  // Play into the hole. What is proven here is the mechanism, not the throughput of a 16 KB/s
  // link: the player asks the browser for the hole it is about to meet.
  await expect
    .poll(async () => (await read(player)).holes, { timeout: 120_000, intervals: [500] })
    .toBeGreaterThanOrEqual(1);
  const after = await read(player);
  console.log('172c hole asked for', JSON.stringify(after));
  // And the film goes on past it (data arrives at 16 KB/s, so this is slow by physics).
  await expect
    .poll(async () => (await read(player)).t, { timeout: 180_000, intervals: [500] })
    .toBeGreaterThan(9);
  console.log('172c crossed the hole', JSON.stringify(await read(player)));
});
