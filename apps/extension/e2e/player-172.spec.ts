/// <reference types="chrome" />
// Plan 172 (owner 2026-11-17): the bar paints a place as loaded; the internet is cut; a jump to
// that place must play from what is held, with no loader — never "as if nothing was downloaded".
// This spec reproduces the report and prints every number, so the cause is measured.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { call, openPlayer } from './helpers.ts';

type St = {
  t: number;
  d: number;
  rs: number;
  ns: number;
  paused: boolean;
  seeking: boolean;
  ranges: string;
  held: number;
  loader: boolean;
  err: string | undefined;
  src: string;
};

const read = (p: Page) =>
  p.evaluate<St>(() => {
    const v = document.querySelector('video') as HTMLVideoElement | null;
    if (!v)
      return {
        t: 0,
        d: 0,
        rs: 0,
        ns: 0,
        paused: true,
        seeking: false,
        ranges: '',
        held: 0,
        loader: false,
        err: 'no video',
        src: '',
      };
    const parts: string[] = [];
    let held = 0;
    for (let i = 0; i < v.buffered.length; i++) {
      parts.push(`${v.buffered.start(i).toFixed(2)}-${v.buffered.end(i).toFixed(2)}`);
      held += v.buffered.end(i) - v.buffered.start(i);
    }
    const l = document.querySelector('[data-testid="player-load-percent"]') as HTMLElement | null;
    return {
      t: Math.round(v.currentTime * 100) / 100,
      d: Math.round(v.duration * 100) / 100,
      rs: v.readyState,
      ns: v.networkState,
      paused: v.paused,
      seeking: v.seeking,
      ranges: parts.join(' '),
      held: Math.round(held * 100) / 100,
      loader: !!l && !l.hidden,
      err: v.error ? `${v.error.code}:${v.error.message}` : undefined,
      src: v.currentSrc.replace(/\?.*$/, ''),
    };
  });

for (const [label, page, path] of [
  ['plain file', 'd1', 'd1/video.webm'],
  ['HLS', 'd4', 'd4/master.m3u8'],
] as const) {
  test(`172: a ${label} place painted as loaded plays with the internet cut`, async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    test.setTimeout(240_000);
    await call(context, extensionId, 'settings.update', { playback: { prefetch: 300 } });
    const { player } = await openPlayer(
      { context, extensionId, serviceWorker, fixtures },
      page,
      path,
    );
    const cdp = await context.newCDPSession(player);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 40,
      downloadThroughput: 24 * 1024,
      uploadThroughput: -1,
    });
    await expect
      .poll(async () => (await read(player)).rs, { timeout: 120_000 })
      .toBeGreaterThanOrEqual(3);
    // It plays (autoplay may be refused in a test browser: start it by hand).
    await player.evaluate(() => {
      void (document.querySelector('video') as HTMLVideoElement).play().catch(() => {});
    });
    await expect.poll(async () => (await read(player)).t, { timeout: 60_000 }).toBeGreaterThan(1);
    // Hold the film still, then let the WHOLE of it load (plan 184: a stretch was enough only while
    // the link was fast; at 24 KB/s the playhead caught the loaded edge and the jump below met the
    // loader with nothing left to fetch).
    await player.evaluate(() => {
      (document.querySelector('video') as HTMLVideoElement).pause();
    });
    await expect
      .poll(
        async () => {
          const r = await read(player);
          return r.d > 0 ? r.held - (r.d - 0.6) : -1;
        },
        { timeout: 180_000, intervals: [1000] },
      )
      .toBeGreaterThanOrEqual(0);
    const held = await read(player);
    console.log(`172 ${label} held`, JSON.stringify(held));
    const spans = held.ranges
      .split(' ')
      .filter(Boolean)
      .map((s) => s.split('-').map(Number) as [number, number]);
    const span = spans.filter(([a, b]) => b - a >= 8).pop();
    expect(span, `nothing loaded ahead of the playhead: ${held.ranges}`).toBeDefined();
    const target = Math.max(held.t + 3, (span as [number, number])[0] + 1);

    // The internet is cut, then it plays from the held film.
    await player.evaluate(() => {
      void (document.querySelector('video') as HTMLVideoElement).play().catch(() => {});
    });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await player.waitForTimeout(1500);
    console.log(`172 ${label} after cut`, JSON.stringify(await read(player)));

    // Jump into the place the bar paints as loaded.
    await player.evaluate((x) => {
      (document.querySelector('video') as HTMLVideoElement).currentTime = x;
    }, target);
    for (let i = 0; i < 10; i++) {
      await player.waitForTimeout(500);
      console.log(`172 ${label} +${(i + 1) * 0.5}s`, JSON.stringify(await read(player)));
    }
    const later = await read(player);
    expect(later.seeking, 'the jump never finished').toBe(false);
    expect(later.t, 'the film did not play from held data').toBeGreaterThan(target - 1);
    expect(later.loader, 'a loader over data that is held').toBe(false);
  });
}
