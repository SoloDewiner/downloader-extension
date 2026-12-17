/// <reference types="chrome" />
// Plan 137/138: a dropped link is a wait, not the end. The wait shows its percent, no error is
// shown, and loading goes on by itself when the link is back. The outage is the page's own:
// new requests for the file are refused while `down` is set (Playwright route), over a slow link.
import { expect, shoot, test } from './fixtures.ts';
import { openPlayer } from './helpers.ts';

test('137/138: loading resumes after an outage; the stall shows percent', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.setTimeout(240_000);
  const t = { context, extensionId, serviceWorker, fixtures };
  const { player } = await openPlayer(t, 'd1', 'd1/video.webm');
  const cdp = await context.newCDPSession(player);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 50,
    downloadThroughput: 12 * 1024,
    uploadThroughput: -1,
  });
  let down = false;
  let refused = 0;
  await player.route('**/video.webm*', (route) => {
    if (!down) return route.continue();
    refused++;
    return route.abort('connectionreset');
  });
  await player.reload();
  const video = player.getByTestId('player-video');
  const state = () =>
    video.evaluate((v) => {
      const m = v as HTMLVideoElement;
      let loaded = 0;
      for (let i = 0; i < m.buffered.length; i++) loaded += m.buffered.end(i) - m.buffered.start(i);
      return { loaded, t: m.currentTime, seeking: m.seeking, rs: m.readyState };
    });
  await expect.poll(async () => (await state()).loaded, { timeout: 60_000 }).toBeGreaterThan(2);
  const before = (await state()).loaded;

  // The link drops; a jump far ahead needs data that is not there.
  down = true;
  const seek = player.getByTestId('player-seek');
  await player.mouse.move(100, 300);
  await player.mouse.move(100, 340);
  const box = (await seek.boundingBox()) as { x: number; y: number; width: number; height: number };
  await player.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2);
  const badge = player.getByTestId('player-load-percent');
  await expect(badge).toBeVisible({ timeout: 10_000 });
  // The wait draws its number and its fill; at 0 % the square fill has no height yet, so what is
  // asserted here is the loader face itself (the percent it shows is checked below).
  expect(await badge.locator('.vp-ring, .vp-square-fill').count()).toBe(1);
  const during = await state();
  console.log(
    `137 outage: percent=${await badge.getAttribute('data-percent')} state=${JSON.stringify(during)}`,
  );
  expect(Number(await badge.getAttribute('data-percent'))).toBeLessThan(100);
  await shoot(player, 'recovery-offline-stall');
  await player.waitForTimeout(9000); // the watchdog tries, is refused, backs off, tries again
  console.log(`137 refused requests during the outage: ${refused}`);
  // A plain file's retries are the browser's own (plan 148: no second request for the preview), so
  // the count is only logged; what must hold is below — nothing is lost, no error, it resumes.
  expect((await state()).loaded, 'what was loaded stays').toBeGreaterThanOrEqual(before);
  await expect(player.locator('.vp-error')).toBeHidden();

  // The link is back, fast: it picks up by itself and the wait ends at 100.
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: 400 * 1024,
    uploadThroughput: -1,
  });
  down = false;
  await expect
    .poll(async () => Number(await badge.getAttribute('data-percent')), { timeout: 90_000 })
    .toBe(100);
  await expect(player.locator('.vp-error')).toBeHidden();
  await expect
    .poll(
      async () => {
        const x = await state();
        return x.rs >= 3 && !x.seeking;
      },
      { timeout: 60_000 },
    )
    .toBe(true); // playing again at the place he jumped to
  const after = await state();
  console.log(`137 recovered: ${JSON.stringify(after)} (before the outage ${before.toFixed(1)} s)`);
  expect(after.loaded).toBeGreaterThan(before);
  await shoot(player, 'recovery-resumed');
  await player.close();
});
