/// <reference types="chrome" />
// Plan 172 control: the SAME question as player-172, on a bare <video> element with no player code
// at all. Chrome's own truth: inside a stretch it reports as buffered, does a jump play with the
// link cut? If this sticks too, the cause is Chrome's media cache, not the player.
import { expect, test } from './fixtures.ts';

test('172b: bare video element — a jump inside buffered data with the link cut', async ({
  context,
  fixtures,
}) => {
  test.setTimeout(180_000);
  const page = await context.newPage();
  await page.setContent('<video id="v" style="width:640px" playsinline></video>', {
    waitUntil: 'domcontentloaded',
  });
  await page.evaluate((u) => {
    const v = document.querySelector('#v') as HTMLVideoElement;
    v.src = u;
    void v.play().catch(() => {});
  }, `${fixtures.origin}/m/open/d1/video.webm`);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 40,
    downloadThroughput: 24 * 1024,
    uploadThroughput: -1,
  });
  const st = () =>
    page.evaluate(() => {
      const v = document.querySelector('#v') as HTMLVideoElement;
      const parts: string[] = [];
      let held = 0;
      for (let i = 0; i < v.buffered.length; i++) {
        parts.push(`${v.buffered.start(i).toFixed(2)}-${v.buffered.end(i).toFixed(2)}`);
        held += v.buffered.end(i) - v.buffered.start(i);
      }
      return {
        t: Math.round(v.currentTime * 100) / 100,
        rs: v.readyState,
        ns: v.networkState,
        paused: v.paused,
        seeking: v.seeking,
        held: Math.round(held * 100) / 100,
        ranges: parts.join(' '),
        err: v.error ? `${v.error.code}:${v.error.message}` : undefined,
      };
    });
  await expect
    .poll(async () => (await st()).held, { timeout: 120_000, intervals: [1000] })
    .toBeGreaterThan(6);
  const before = await st();
  console.log('172b before', JSON.stringify(before));
  // The internet is cut.
  await cdp.send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  await page.waitForTimeout(1500);
  console.log('172b after cut', JSON.stringify(await st()));
  const target = Math.min(...before.ranges.split(' ').map((s) => Number(s.split('-')[1]) - 2));
  await page.evaluate(
    (x) => {
      (document.querySelector('#v') as HTMLVideoElement).currentTime = x;
    },
    Math.max(1, target),
  );
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(500);
    console.log(`172b +${(i + 1) * 0.5}s`, JSON.stringify(await st()));
  }
  const after = await st();
  expect(after.seeking, 'the jump never finished').toBe(false);
  expect(after.rs, 'the element never became ready').toBeGreaterThanOrEqual(2);
});
