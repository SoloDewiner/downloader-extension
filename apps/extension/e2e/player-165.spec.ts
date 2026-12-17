/// <reference types="chrome" />
// Plan 165 (owner 2026-11-16): seeking while the link is down must not reset the film to
// "0:00 / live", drop the kept ranges or lock the bar; when the link returns it recovers alone.
import { expect, test } from './fixtures.ts';
import { call } from './helpers.ts';

test('165: seek during an outage keeps place, duration and ranges; recovers by itself', async ({
  context,
  extensionId,
  fixtures,
}) => {
  test.setTimeout(180_000);
  await call(context, extensionId, 'settings.update', { playback: { prefetch: 8 } });
  await context.newPage().then(async (setup) => {
    await setup.goto(`chrome-extension://${extensionId}/options.html`);
    await setup.evaluate(
      ([k, u]) =>
        chrome.storage.session.set({
          [k as string]: {
            id: 'p165',
            title: 'p165',
            live: false,
            kind: 'hls',
            url: u,
            headers: {},
            qualities: [],
          },
        }),
      ['player:p165', fixtures.media('vp9hls/index.m3u8')],
    );
    await setup.close();
  });
  const player = await context.newPage();
  let down = false;
  await player.route('**/vp9hls/**', (route) =>
    down ? route.abort('connectionreset') : route.continue(),
  );
  await player.goto(
    `chrome-extension://${extensionId}/player.html?id=${encodeURIComponent('player:p165')}`,
  );
  const cdp = await context.newCDPSession(player);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 50,
    downloadThroughput: 60 * 1024,
    uploadThroughput: -1,
  });
  const st = () =>
    player.evaluate(() => {
      const v = document.querySelector('video') as HTMLVideoElement | null;
      if (!v) return { t: 0, d: Number.NaN, loaded: 0, rs: 0, n: 0 };
      let loaded = 0;
      for (let i = 0; i < v.buffered.length; i++) loaded += v.buffered.end(i) - v.buffered.start(i);
      return { t: v.currentTime, d: v.duration, loaded, rs: v.readyState, n: v.buffered.length };
    });
  await expect.poll(async () => (await st()).rs, { timeout: 40_000 }).toBeGreaterThanOrEqual(3);
  await expect.poll(async () => (await st()).t, { timeout: 30_000 }).toBeGreaterThan(3);
  const before = await st();
  console.log('165 before', JSON.stringify(before));
  expect(Number.isFinite(before.d)).toBe(true);

  down = true;
  const target = before.d * 0.8;
  await player.evaluate((x) => {
    (document.querySelector('video') as HTMLVideoElement).currentTime = x;
  }, target);
  await player.waitForTimeout(15_000);
  const during = await st();
  console.log('165 during', JSON.stringify(during), 'target', target);
  expect(Number.isFinite(during.d)).toBe(true);
  expect(during.t).toBeGreaterThan(target - 2);
  expect(during.loaded).toBeGreaterThanOrEqual(before.loaded - 0.5);

  // The bar is not locked: a jump back into kept data works at once.
  await player.evaluate(() => {
    (document.querySelector('video') as HTMLVideoElement).currentTime = 1;
  });
  await expect.poll(async () => (await st()).rs, { timeout: 5_000 }).toBeGreaterThanOrEqual(3);
  await player.evaluate((x) => {
    (document.querySelector('video') as HTMLVideoElement).currentTime = x;
  }, target);

  down = false;
  await expect
    .poll(async () => (await st()).rs, { timeout: 60_000, message: 'recovers alone' })
    .toBeGreaterThanOrEqual(3);
  const after = await st();
  console.log('165 after', JSON.stringify(after));
  expect(after.t).toBeGreaterThan(target - 2);
  expect(after.loaded).toBeGreaterThanOrEqual(before.loaded - 0.5);
});
