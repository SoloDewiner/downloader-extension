/// <reference types="chrome" />
// Plan 161 (owner 2026-11-13, step back ~5 s sent the film to 0:00): a still playhead makes the player reopen the source more than once; the resume place must survive. Plan 159 (owner 2026-11-13): the bar said "loaded here", the film stood still on it, the centre
// showed no wait and nothing was downloading. Simulated: the element reports playing (paused
// false) while the playhead cannot move over data it holds. Expected: the loader shows, the
// player nudges, and once the playhead moves again the loader is gone.
import { expect, test } from './fixtures.ts';
import { call } from './helpers.ts';

test('161: repeated reopen over a still playhead keeps the resume place, not 0:00', async ({
  context,
  extensionId,
  fixtures,
}) => {
  test.setTimeout(120_000);
  await call(context, extensionId, 'settings.update', { playback: { prefetch: 8 } });
  const key = 'player:p161';
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/options.html`);
  await setup.evaluate(
    ([k, u]) =>
      chrome.storage.session.set({
        [k as string]: {
          id: 'p161',
          title: 'p161',
          live: false,
          kind: 'hls',
          url: u,
          headers: {},
          qualities: [],
        },
      }),
    [key, fixtures.media('vp9hls/index.m3u8')],
  );
  await setup.close();
  const player = await context.newPage();
  await player.goto(`chrome-extension://${extensionId}/player.html?id=${encodeURIComponent(key)}`);
  await expect
    .poll(() => player.evaluate(() => document.querySelector('video')?.readyState ?? 0), {
      timeout: 40_000,
    })
    .toBeGreaterThanOrEqual(3);
  // Stand still over loaded data while the element claims to be playing.
  await player.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement;
    v.muted = true;
    v.pause();
    Object.defineProperty(v, 'paused', { get: () => false, configurable: true });
  });
  await expect
    .poll(
      () =>
        player.evaluate(() => (document.querySelector('video') as HTMLVideoElement).currentTime),
      {
        timeout: 30_000,
      },
    )
    .toBeGreaterThan(4);
  const place = await player.evaluate(
    () => (document.querySelector('video') as HTMLVideoElement).currentTime,
  );
  await player.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement;
    v.pause();
    Object.defineProperty(v, 'paused', { get: () => false, configurable: true });
  });
  // Long enough for the freeze path to reopen more than once.
  await player.waitForTimeout(25_000);
  await player.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement;
    // biome-ignore lint/performance/noDelete: restore the prototype getter
    delete (v as unknown as { paused?: boolean }).paused;
    void v.play();
  });
  await player.waitForTimeout(4_000);
  const now = await player.evaluate(
    () => (document.querySelector('video') as HTMLVideoElement).currentTime,
  );
  console.log(`161 place before ${place.toFixed(2)} s, after ${now.toFixed(2)} s`);
  expect(now).toBeGreaterThan(place - 2);
});
