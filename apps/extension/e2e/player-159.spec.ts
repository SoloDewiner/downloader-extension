/// <reference types="chrome" />
// Plan 159 (owner 2026-11-13): the bar said "loaded here", the film stood still on it, the centre
// showed no wait and nothing was downloading. Simulated: the element reports playing (paused
// false) while the playhead cannot move over data it holds. Expected: the loader shows, the
// player nudges, and once the playhead moves again the loader is gone.
import { expect, test } from './fixtures.ts';
import { call } from './helpers.ts';

test('159: playing over loaded data with a still playhead shows the loader, then clears', async ({
  context,
  extensionId,
  fixtures,
}) => {
  test.setTimeout(120_000);
  await call(context, extensionId, 'settings.update', { playback: { prefetch: 8 } });
  const key = 'player:p159';
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/options.html`);
  await setup.evaluate(
    ([k, u]) =>
      chrome.storage.session.set({
        [k as string]: {
          id: 'p159',
          title: 'p159',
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
  const loader = player.getByTestId('player-load-percent');
  const t0 = Date.now();
  await expect(loader).toBeVisible({ timeout: 8_000 });
  console.log(`159 loader shown after ${Date.now() - t0} ms over loaded data`);
  // The playhead can move again: the loader must leave, nothing stale.
  await player.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement;
    // biome-ignore lint/performance/noDelete: restore the prototype getter
    delete (v as unknown as { paused?: boolean }).paused;
    void v.play();
  });
  await expect(loader).toBeHidden({ timeout: 8_000 });
  const moved = await player.evaluate(async () => {
    const v = document.querySelector('video') as HTMLVideoElement;
    const a = v.currentTime;
    await new Promise((r) => setTimeout(r, 1500));
    return v.currentTime - a;
  });
  expect(moved).toBeGreaterThan(0.5);
});
