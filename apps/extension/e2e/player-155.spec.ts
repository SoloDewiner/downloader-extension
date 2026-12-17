/// <reference types="chrome" />
// Plans 155 + 156 (owner 2026-11-13): look-ahead cap (paused or playing), start timing, loader
// styles, kept ranges never erased from the bar, hover over a downloaded place: instant, no
// spinner, no network. HLS fixture: 30 s VP9 in 2 s pieces.
import type { BrowserContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { call } from './helpers.ts';

type T = {
  context: BrowserContext;
  extensionId: string;
  fixtures: { media(path: string, flags?: string[]): string };
};

async function openHls(t: T, id: string, flags: string[] = []): Promise<Page> {
  const key = `player:${id}`;
  const setup = await t.context.newPage();
  await setup.goto(`chrome-extension://${t.extensionId}/options.html`);
  await setup.evaluate(
    ([k, u, i]) =>
      chrome.storage.session.set({
        [k as string]: {
          id: i,
          title: i,
          live: false,
          kind: 'hls',
          url: u,
          headers: {},
          qualities: [],
        },
      }),
    [key, t.fixtures.media('vp9hls/index.m3u8', flags), id],
  );
  await setup.close();
  const player = await t.context.newPage();
  await player.goto(
    `chrome-extension://${t.extensionId}/player.html?id=${encodeURIComponent(key)}`,
  );
  return player;
}

const ahead = (p: Page) =>
  p.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement;
    for (let i = 0; i < v.buffered.length; i++)
      if (v.buffered.start(i) <= v.currentTime + 0.3 && v.buffered.end(i) > v.currentTime)
        return v.buffered.end(i) - v.currentTime;
    return 0;
  });
const readyState = (p: Page) =>
  p.evaluate(() => (document.querySelector('video') as HTMLVideoElement | null)?.readyState ?? 0);

test('156: paused or playing, the film never loads past the look-ahead window', async ({
  context,
  extensionId,
  fixtures,
}) => {
  test.setTimeout(150_000);
  const t = { context, extensionId, fixtures };
  await call(context, extensionId, 'settings.update', { playback: { prefetch: 6 } });
  const player = await openHls(t, 'cap6');
  await expect.poll(() => readyState(player), { timeout: 40_000 }).toBeGreaterThanOrEqual(3);
  await player.evaluate(() => (document.querySelector('video') as HTMLVideoElement).pause());
  await player.waitForTimeout(14_000);
  const paused = await ahead(player);
  console.log(`156 paused, window 6 s: buffered ahead ${paused.toFixed(1)} s`);
  expect(paused, 'paused: stays within the window (+ one 2 s piece)').toBeLessThanOrEqual(8.5);
  expect(paused).toBeGreaterThanOrEqual(5);
  // playing: ahead stays near the window, never the whole film
  await player.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement;
    v.muted = true;
    void v.play();
  });
  const seen: number[] = [];
  for (let i = 0; i < 8; i++) {
    await player.waitForTimeout(1000);
    seen.push(await ahead(player));
  }
  console.log(`156 playing, window 6 s: ahead ${seen.map((n) => n.toFixed(1)).join(' ')}`);
  for (const a of seen) expect(a).toBeLessThanOrEqual(8.5);
  expect(Math.max(...seen)).toBeGreaterThanOrEqual(5);
  await player.close();

  // The explicit "Unlimited" choice loads the whole film while paused.
  await call(context, extensionId, 'settings.update', { playback: { prefetchUnit: 'unlimited' } });
  const open2 = await openHls(t, 'cap-unl');
  await expect.poll(() => readyState(open2), { timeout: 40_000 }).toBeGreaterThanOrEqual(3);
  await open2.evaluate(() => (document.querySelector('video') as HTMLVideoElement).pause());
  await expect.poll(() => ahead(open2), { timeout: 30_000 }).toBeGreaterThan(26);
  await open2.close();
  await call(context, extensionId, 'settings.update', { playback: { prefetchUnit: 'seconds' } });
});

test('155: start timing, loader styles, kept ranges, hover over a downloaded place', async ({
  context,
  extensionId,
  fixtures,
}) => {
  test.setTimeout(240_000);
  const t = { context, extensionId, fixtures };
  await call(context, extensionId, 'settings.update', {
    playback: { prefetch: 6, loaderStyle: 'square', statsPosition: 'top-right' },
  });
  const player = await openHls(t, 'p155');
  const requests: string[] = [];
  player.on('request', (r) => requests.push(r.url()));
  await expect.poll(() => readyState(player), { timeout: 40_000 }).toBeGreaterThanOrEqual(3);

  // item 1: timings exist and the first piece is asked for at once
  const timing = await player.evaluate(() => {
    const d = (document.querySelector('video') as HTMLVideoElement).dataset;
    return { req: Number(d.firstRequestMs), byte: Number(d.firstByteMs) };
  });
  console.log(`155 start: first request ${timing.req} ms, first byte ${timing.byte} ms`);
  expect(timing.req).toBeLessThan(1500);
  expect(timing.byte).toBeGreaterThan(0);

  // item 7: stats corner shows live numbers
  const stats = player.getByTestId('player-stats');
  await expect(stats).toBeVisible();
  await expect(stats).toContainText('↓');

  // item 3: square style, no spinning wheel anywhere
  expect(await player.locator('.vp-spin, .vp-ring-arc').count()).toBe(0);

  // jump far into unloaded film, then to another unloaded place: the first stretch stays drawn
  await player.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement;
    v.muted = true;
    void v.play();
  });
  await player.waitForTimeout(1500);
  await player.evaluate(() => {
    (document.querySelector('video') as HTMLVideoElement).currentTime = 20;
  });
  await expect.poll(() => ahead(player), { timeout: 20_000 }).toBeGreaterThan(4);
  const loader = await player.evaluate(() => {
    const el = document.querySelector('[data-testid="player-load-percent"]') as HTMLElement | null;
    return el?.dataset.style;
  });
  expect(loader).toBe('square');
  await player.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement;
    v.pause();
    v.currentTime = 12; // unbuffered, between the two kept parts
  });
  await player.waitForTimeout(300);
  const weights = await player.evaluate(() =>
    [...document.querySelectorAll('.vp-seek-range')].map((e) => {
      const c = getComputedStyle(e);
      return `${e.classList.contains('vp-seek-range-here') ? 'here' : 'far'} ${c.opacity}/${c.height}`;
    }),
  );
  console.log(`155 ranges drawn after seeking back to unbuffered: ${weights.join(' ')}`);
  expect(weights.length, 'both kept parts are on the bar').toBeGreaterThanOrEqual(2);
  // Plan 173 (owner 2026-11-17): exactly the part under the playhead is painted solid (0.9) and
  // every island faint (0.3); no other weight is allowed.
  const hereParts = weights.filter((w) => w.startsWith('here'));
  expect(hereParts.length, 'one solid stretch under the playhead').toBe(1);
  const opacities = new Set(weights.map((w) => w.split(' ')[1]));
  expect([...opacities].sort(), 'only the two bar weights').toEqual(['0.3/4px', '0.9/4px']);
  await player.waitForTimeout(6000);

  // item 5: hover over a place that was downloaded: picture at once, no spinner, no network
  const bar = player.getByTestId('player-seek');
  const box = (await bar.boundingBox()) as { x: number; y: number; width: number; height: number };
  await player.waitForTimeout(3000);
  const before = requests.length;
  console.log(
    `155 ranges before hover: ${await player.evaluate(() => {
      const v = document.querySelector('video') as HTMLVideoElement;
      return [...Array(v.buffered.length).keys()]
        .map((i) => `${v.buffered.start(i).toFixed(1)}-${v.buffered.end(i).toFixed(1)}`)
        .join(' ');
    })}`,
  );
  const x = box.x + (box.width * 24) / 30;
  await bar.hover({ position: { x: x - box.x, y: box.height / 2 } });
  const t0 = Date.now();
  await expect(player.locator('.vp-seek-frame[data-frame]')).toHaveCount(1, { timeout: 100 });
  console.log(`155 hover: frame after ${Date.now() - t0} ms`);
  expect(await player.locator('.vp-seek-preview-wait').count()).toBe(0);
  await player.waitForTimeout(2500);
  expect(await player.locator('.vp-seek-preview-wait').count()).toBe(0);
  // the ~1 KB playlist may be asked again (hls.js does not route playlists through our loader); media is not
  const fresh = requests.slice(before).filter((u) => /\/m\//.test(u) && !/\.m3u8/.test(u));
  console.log(
    `155 cache keys: ${await player.evaluate(() => (document.querySelector('video') as HTMLVideoElement).dataset.cachedKeys)}`,
  );
  console.log(
    `155 loader log: ${await player.evaluate(() => ((globalThis as unknown as { __vpl?: string[] }).__vpl ?? []).join(' '))}`,
  );
  console.log(`155 hover requests: ${fresh.join(' ')}`);
  console.log(`155 hover: ${fresh.length} media requests while hovering a downloaded place`);
  expect(fresh, 'no download for a downloaded place').toEqual([]);
  await player.close();
});

test('155: the loader climbs to 100 and playback resumes within ~300 ms', async ({
  context,
  extensionId,
  fixtures,
}) => {
  test.setTimeout(120_000);
  const t = { context, extensionId, fixtures };
  await call(context, extensionId, 'settings.update', {
    playback: { prefetch: 6, loaderStyle: 'ring', chunkSeconds: 2 },
  });
  const player = await openHls(t, 'resume', ['trickle']);
  await expect.poll(() => readyState(player), { timeout: 60_000 }).toBeGreaterThanOrEqual(3);
  await player.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement;
    v.muted = true;
    v.pause();
    (window as unknown as { __m: { hit: number; move: number } }).__m = { hit: 0, move: 0 };
    const w = window as unknown as { __m: { hit: number; move: number } };
    const from = 20;
    setInterval(() => {
      const el = document.querySelector('[data-testid="player-load-percent"]') as HTMLElement;
      if (!w.__m.hit && el && !el.hidden && Number(el.dataset.percent) >= 100)
        w.__m.hit = performance.now();
      if (w.__m.hit && !w.__m.move && !v.paused && v.currentTime > from + 0.05)
        w.__m.move = performance.now();
    }, 20);
    v.currentTime = from;
    void v.play();
  });
  await expect
    .poll(() => player.evaluate(() => (window as unknown as { __m: { move: number } }).__m.move), {
      timeout: 60_000,
    })
    .toBeGreaterThan(0);
  const m = await player.evaluate(
    () => (window as unknown as { __m: { hit: number; move: number } }).__m,
  );
  console.log(`155 resume: 100% -> playhead moves after ${Math.round(m.move - m.hit)} ms`);
  expect(m.move - m.hit).toBeLessThanOrEqual(450);
  await player.close();
});
