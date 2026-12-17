/// <reference types="chrome" />
// Plan 140: HLS the test Chromium can decode (VP9 fMP4, 15 segments of 2 s), watched through its
// requests: after a jump the first segment asked for is the one at the target, nothing is asked
// for twice (the buffer is kept), and a dropped link is waited out and picked up again.
import { expect, shoot, test } from './fixtures.ts';
import { call } from './helpers.ts';

test('140: HLS jump starts at the target, kept buffer, outage recovery', async ({
  context,
  extensionId,
  fixtures,
}) => {
  test.setTimeout(180_000);
  // A short look-ahead (6 s), so the player does not simply load the whole film at once.
  await call(context, extensionId, 'settings.update', { playback: { prefetch: 6 } });
  const url = fixtures.media('vp9hls/index.m3u8');
  const key = 'player:hls-vp9';
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/options.html`);
  await setup.evaluate(
    ([k, u]) =>
      chrome.storage.session.set({
        [k as string]: {
          id: 'hls-vp9',
          title: 'VP9 HLS',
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
  const segs: number[] = [];
  let down = false;
  let refused = 0;
  await player.route('**/*.m4s', (route) => {
    const n = Number(/seg-(\d+)/.exec(route.request().url())?.[1]);
    if (down) {
      refused++;
      return route.abort('connectionreset');
    }
    segs.push(n);
    return route.continue();
  });
  await player.goto(`chrome-extension://${extensionId}/player.html?id=${encodeURIComponent(key)}`);
  const video = player.getByTestId('player-video');
  const st = () =>
    video.evaluate((v) => {
      const m = v as HTMLVideoElement;
      return {
        t: m.currentTime,
        rs: m.readyState,
        seeking: m.seeking,
        ranges: [...Array(m.buffered.length).keys()].map((i) => [
          m.buffered.start(i),
          m.buffered.end(i),
        ]),
      };
    });
  const ready = () =>
    expect
      .poll(
        async () => {
          const x = await st();
          return x.rs >= 3 && !x.seeking;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
  await video.evaluate((v) => (v as HTMLVideoElement).pause());
  await expect.poll(async () => (await st()).rs, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  await player.waitForTimeout(2500);
  console.log(`140 open: segments asked ${segs.join(',')}`);
  expect(segs[0]).toBe(0);
  expect(Math.max(...segs), 'only about 6 s ahead was loaded').toBeLessThanOrEqual(5);

  // Jump to 21 s (segment 10): the first segment asked for must be at the target.
  const mark = segs.length;
  await video.evaluate((v) => {
    (v as HTMLVideoElement).currentTime = 21;
  });
  await ready();
  const afterJump = segs.slice(mark);
  console.log(`140 jump to 21 s: segments asked ${afterJump.join(',')}`);
  expect(afterJump[0], 'loading starts at the target, not far ahead of it').toBeGreaterThanOrEqual(
    9,
  );
  expect(afterJump[0]).toBeLessThanOrEqual(11);
  expect(
    afterJump.filter((n) => n > 4 && n < 9),
    'nothing between old and new place',
  ).toEqual([]);

  // Back to the start and to 21 again: nothing is downloaded twice, both places stay on the bar.
  await video.evaluate((v) => {
    (v as HTMLVideoElement).currentTime = 0;
  });
  await ready();
  await video.evaluate((v) => {
    (v as HTMLVideoElement).currentTime = 21;
  });
  await ready();
  const twice = segs.filter((n, i) => segs.indexOf(n) !== i);
  console.log(`140 requests: ${segs.join(',')} repeated: ${twice.join(',') || 'none'}`);
  expect(twice, 'a loaded segment is not fetched again').toEqual([]);
  expect((await st()).ranges.length, 'both places stay buffered').toBeGreaterThanOrEqual(2);
  await shoot(player, 'hls-kept-buffer');

  // The link drops; a jump to unloaded film waits, shows the ring, and resumes when it is back.
  down = true;
  await player.mouse.move(100, 300);
  await player.mouse.move(100, 340);
  await video.evaluate((v) => {
    (v as HTMLVideoElement).currentTime = 28;
  });
  const ring = player.getByTestId('player-load-percent');
  await expect(ring).toBeVisible({ timeout: 10_000 });
  await player.waitForTimeout(8000);
  console.log(`140 outage: refused ${refused}, percent ${await ring.getAttribute('data-percent')}`);
  expect(refused, 'the player kept asking').toBeGreaterThanOrEqual(2);
  await expect(player.locator('.vp-error')).toBeHidden();
  await shoot(player, 'hls-outage');
  down = false;
  await ready();
  const end = await st();
  console.log(`140 recovered at ${end.t.toFixed(1)} s`);
  expect(end.t).toBeGreaterThan(27);
  await player.close();
});
