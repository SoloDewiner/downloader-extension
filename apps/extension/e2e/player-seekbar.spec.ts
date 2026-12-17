/// <reference types="chrome" />
// Plan 131: load percent after open and every seek, buffered ranges on the bar, hover preview
// with h:mm:ss and a picture. The link is throttled with CDP so the file really loads over time.
import { expect, shoot, test } from './fixtures.ts';
import { openPlayer } from './helpers.ts';

const KBPS = 15; // KB/s: the 20 s fixture (about 1 MB) takes over a minute to arrive

declare global {
  interface Window {
    __pct: number[];
  }
}

test('131: load percent, buffered ranges and hover preview on a slow file', async ({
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
    downloadThroughput: KBPS * 1024,
    uploadThroughput: -1,
  });
  // Every change of the percent, recorded inside the page.
  await player.addInitScript(() => {
    window.__pct = [];
    new MutationObserver(() => {
      const v = document.querySelector('[data-percent]')?.getAttribute('data-percent');
      if (v !== null && v !== undefined && window.__pct[window.__pct.length - 1] !== Number(v))
        window.__pct.push(Number(v));
    }).observe(document, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-percent'],
      childList: true,
    });
  });
  await player.reload();
  // Paused by the viewer shows no ring (plan 146): play, as a viewer who pressed Play.
  await player.getByTestId('player-video').evaluate((el) => {
    const v = el as HTMLVideoElement;
    v.muted = true;
    void v.play().catch(() => {});
  });
  const percent = player.getByTestId('player-load-percent');
  const ranges = player.locator('.vp-seek-range');
  const seek = player.getByTestId('player-seek');
  const pct = () => player.evaluate(() => window.__pct.slice());

  // (a) after open the percent shows and counts up to 100
  await expect(percent).toBeVisible({ timeout: 20_000 });
  await shoot(player, 'seekbar-open-percent');
  // Plan 148: one wait = one climb from 0 that never falls; the ring leaves once it is through.
  await expect(percent).toBeHidden({ timeout: 120_000 });
  const opened = await pct();
  console.log(`131a open percent: ${opened.join(',')}`);
  expect(opened[0]).toBeLessThan(30);
  expect(opened).toContain(100);
  // Never falls inside a climb: a lower number only ever means the next wall starting from 0.
  expect(opened.every((n, i) => i === 0 || n >= (opened[i - 1] as number) || n === 0)).toBe(true);

  // (c) hover: the time at once, the picture soon after
  await player.evaluate(() => (document.querySelector('video') as HTMLVideoElement).pause());
  // The bar answers hover only once the film's length is known (a slow file can still be opening).
  await expect
    .poll(() =>
      player.evaluate(() =>
        Number.isFinite((document.querySelector('video') as HTMLVideoElement).duration),
      ),
    )
    .toBe(true);
  const box = (await seek.boundingBox()) as { x: number; y: number; width: number; height: number };
  await player.mouse.move(100, 300); // wake the controls (they hide while it plays)
  await player.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
  const t0 = Date.now();
  const stamp = player.getByTestId('player-seek-time');
  await expect(stamp).toHaveText(/^\d:\d\d:\d\d$/, { timeout: 2000 });
  console.log(`131c time shown after ${Date.now() - t0} ms: ${await stamp.textContent()}`);
  // Plan 149: the preview picture of a place not loaded comes from a tagged copy of the address, so
  // the film's own loaded-parts map gets no scraps from hovering (the picture itself is proven in
  // the recorded server-desktop run; here the film is still waiting, so the second request holds).
  await player.waitForTimeout(1500);
  const heldParts = await player.evaluate(
    () => (document.querySelector('video') as HTMLVideoElement).buffered.length,
  );
  expect(heldParts, 'hovering must not add loaded parts to the film').toBeLessThanOrEqual(2);
  await player.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
  await expect(stamp).toHaveText(/^0:00:1\d$/);
  await shoot(player, 'seekbar-hover-preview-late');

  // (a, b) a jump far ahead: the percent starts over, a second buffered range appears
  const before = (await pct()).length;
  await player.mouse.click(box.x + box.width * 0.9, box.y + box.height / 2);
  await expect.poll(async () => (await pct()).length, { timeout: 30_000 }).toBeGreaterThan(before);
  await shoot(player, 'seekbar-seek-percent');
  await expect(percent).toBeHidden({ timeout: 120_000 });
  const afterSeek = (await pct()).slice(before);
  console.log(`131a seek percent: ${afterSeek.join(',')}`);
  expect(afterSeek[0]).toBeLessThan(50);
  await expect.poll(async () => ranges.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  console.log(`131b ranges after the jump: ${await ranges.count()}`);
  await shoot(player, 'seekbar-buffered-ranges');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await player.close();
});
