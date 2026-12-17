/// <reference types="chrome" />
// Plan 004: network detection against the fixtures — one Media per video, no duplicates from
// variants, segments or BaseURL files; badge shows the count; navigation clears it.

import type { Media } from '@downloader-extension/core';
import { FIXTURES } from '@downloader-extension/fixtures';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { capability, expect, fixtureState, test } from './fixtures.ts';

async function tabIdOf(sw: Worker, page: Page): Promise<number> {
  const url = page.url();
  return sw.evaluate(async (u) => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => x.url === u);
    if (t?.id === undefined) throw new Error(`no tab for ${u}`);
    return t.id;
  }, url);
}

async function media(
  context: BrowserContext,
  extensionId: string,
  tabId: number,
): Promise<Media[]> {
  const res = await capability<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
  if (!res.ok) throw new Error(String(res.error));
  return res.data ?? [];
}

/** Waits until the count has held still for a beat — detection is asynchronous. */
async function settled(
  context: BrowserContext,
  extensionId: string,
  tabId: number,
  want: number,
): Promise<Media[]> {
  let list: Media[] = [];
  await expect
    .poll(
      async () => {
        list = await media(context, extensionId, tabId);
        return list.length;
      },
      { timeout: 15_000 },
    )
    .toBe(want);
  await new Promise((r) => setTimeout(r, 750));
  list = await media(context, extensionId, tabId);
  expect(list.map((m) => m.sources[0]?.url)).toHaveLength(want);
  return list;
}

/**
 * Videos per fixture page once every layer runs: network (004), manifests (006), page hooks,
 * DOM, links and player configs (005). D17 canvas is plan 011.
 */
const EXPECTED: [id: string, count: number, kinds: string[]][] = [
  ['d1', 8, ['file']],
  ['d2', 4, ['file']],
  ['d3-ts', 1, ['hls']],
  ['d3-fmp4', 1, ['hls']],
  ['d3-api', 1, ['hls']],
  ['d4', 1, ['hls']],
  ['d5', 1, ['hls']],
  ['d6-skd', 1, ['hls']],
  ['d7', 1, ['hls']],
  ['d8', 1, ['hls']],
  ['d9', 1, ['hls']],
  ['d10', 1, ['hls']],
  ['d11-number', 1, ['dash']],
  ['d11-time', 1, ['dash']],
  ['d11-list', 1, ['dash']],
  ['d11-ranges', 1, ['dash']],
  ['d11-base', 1, ['dash']],
  ['d11-multiperiod', 1, ['dash']],
  ['d12', 1, ['dash']],
  ['d13', 1, ['smooth']],
  ['d15-fetch', 1, ['mse']],
  ['d15-ws', 1, ['mse']],
  ['d1-mirrors', 1, ['file']],
  ['d15-switch', 1, ['mse']],
  ['d17', 1, ['canvas']],
  ['d18', 2, ['canvas', 'webrtc']],
  ['d21', 4, ['dash', 'file', 'hls']],
];

for (const [id, count, kinds] of EXPECTED) {
  test(`${id}: ${count} media detected`, async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const page = await context.newPage();
    await page.goto(fixtures.page(id));
    await fixtureState(page);
    const tabId = await tabIdOf(serviceWorker, page);
    const list = await settled(context, extensionId, tabId, count);
    expect([...new Set(list.map((m) => m.kind))].sort()).toEqual(kinds);
    // The badge counts what the popup lists: files under 1 MB are hidden by default (plan 057).
    const shown = list.filter(
      (m) => !(m.kind === 'file' && (m.sources[0]?.size ?? Number.POSITIVE_INFINITY) < 1024 * 1024),
    ).length;
    await expect
      .poll(() => serviceWorker.evaluate((t) => chrome.action.getBadgeText({ tabId: t }), tabId))
      .toBe(shown ? String(shown) : '');
  });
}

test('d4: the master absorbs its variant, audio and subtitle playlists', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d4'));
  await fixtureState(page);
  const [m] = await settled(context, extensionId, await tabIdOf(serviceWorker, page), 1);
  expect(m?.sources[0]?.url).toMatch(/\/d4\/master\.m3u8$/);
  expect(m?.sources.slice(1).every((s) => s.role === 'variant')).toBe(true);
  expect(m?.sources.length).toBeGreaterThan(1);
});

test('d9 is flagged live', async ({ context, extensionId, serviceWorker, fixtures }) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d9'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  await expect.poll(async () => (await media(context, extensionId, tabId))[0]?.live).toBe(true);
});

test('d2: disguised files are identified by their bytes; probe agrees', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d2'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  const list = await settled(context, extensionId, tabId, 4);
  for (const m of list) {
    expect(m.sources[0]?.container).toBe('mp4');
    expect(m.sources[0]?.evidence.some((e) => e.via === 'probe')).toBe(true);
  }
  const probed = await capability(context, extensionId, 'detection.probe', {
    tabId,
    sourceId: list[0]?.sources[0]?.id,
  });
  expect(probed).toEqual({ ok: true, data: { sniffed: { kind: 'file', container: 'mp4' } } });
});

test('d20: media inside iframes and shadow roots, and the lazy player after its click', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d20'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  // The lazy player's URL is already in the page script (found as config before the click).
  await settled(context, extensionId, tabId, 5);
  await page.click('#play');
  await expect(page.locator('body')).toHaveAttribute('data-state', 'lazy-ready');
  const list = await settled(context, extensionId, tabId, 5);
  expect(new Set(list.flatMap((m) => m.frames)).size).toBeGreaterThan(1);
});

test('navigating away clears the tab and its badge', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d1'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  await settled(context, extensionId, tabId, 8);
  await page.goto(fixtures.origin);
  await settled(context, extensionId, tabId, 0);
  expect(await serviceWorker.evaluate((t) => chrome.action.getBadgeText({ tabId: t }), tabId)).toBe(
    '',
  );
});

test('detections survive a service-worker restart', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d3-ts'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  await settled(context, extensionId, tabId, 1);
  await new Promise((r) => setTimeout(r, 400)); // let the debounced write land
  await serviceWorker.evaluate(() => {
    (globalThis as { __vgMarker?: number }).__vgMarker = 1;
  });
  // Stop the worker the way Chrome does when idle; the next message wakes a fresh one.
  const cdp = await context.newCDPSession(page);
  // In the full gate the first close was once ignored (worker still answering 5 s later):
  // the close is sent again on every poll until the old worker is gone.
  const stop = async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(extensionId));
    if (sw) await cdp.send('Target.closeTarget', { targetId: sw.targetId }).catch(() => {});
    return !!sw;
  };
  expect(await stop()).toBe(true);
  await expect
    .poll(
      async () => {
        const alive = await serviceWorker.evaluate(() => 1).catch(() => 'gone');
        if (alive !== 'gone') await stop();
        return alive;
      },
      { timeout: 15_000, intervals: [500, 1000, 2000] },
    )
    .toBe('gone');
  const list = await media(context, extensionId, tabId);
  expect(list).toHaveLength(1);
  const fresh = context.serviceWorkers().at(-1);
  expect(
    await fresh?.evaluate(() => (globalThis as { __vgMarker?: number }).__vgMarker),
  ).toBeUndefined();
});

// Plan 006: manifests are parsed into renditions, tracks, duration, live and DRM — checked
// against what the fixture catalog says each page holds.
const MANIFEST_PAGES = FIXTURES.filter(
  (f) =>
    f.media.length === 1 &&
    f.media[0]?.via !== 'mse' &&
    (f.media[0]?.via === 'hook' || /\.(m3u8|mpd)$|\/Manifest$/.test(f.media[0]?.path ?? '')),
);

for (const f of MANIFEST_PAGES) {
  const item = f.media[0];
  if (!item) continue;
  test(`${f.id}: renditions, tracks, duration and DRM from the manifest`, async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const page = await context.newPage();
    await page.goto(fixtures.page(f.id));
    await fixtureState(page);
    const tabId = await tabIdOf(serviceWorker, page);
    let m: Media | undefined;
    await expect
      .poll(
        async () => {
          [m] = await media(context, extensionId, tabId);
          return m?.renditions.length || m?.duration || m?.live || m?.drm ? 'parsed' : 'pending';
        },
        { timeout: 15_000 },
      )
      .toBe('parsed');
    const e = item.expect;
    if (e.kind === 'drm') {
      expect(m?.drm).toBe(true);
      return;
    }
    expect(m?.drm).toBe(false);
    if (e.kind === 'recording') {
      expect(m?.live).toBe(true);
      return;
    }
    expect(m?.live).toBe(false);
    expect(m?.duration).toBeCloseTo(e.duration, 0);
    if (item.renditions) {
      expect(m?.renditions.map((r) => `${r.height}p`)).toEqual(item.renditions);
      expect(m?.renditions[0]?.estimatedSize).toBeGreaterThan(0);
    }
    const audio = m?.tracks
      .filter((t) => t.type === 'audio')
      .map((t) => t.lang)
      .sort();
    const subs = m?.tracks
      .filter((t) => t.type === 'subtitle')
      .map((t) => t.lang)
      .sort();
    if (item.tracks?.audio) expect(audio).toEqual([...item.tracks.audio].sort());
    if (item.tracks?.subtitles) expect(subs).toEqual([...item.tracks.subtitles].sort());
  });
}

test('d15: the MSE session is a blob: Media fed with data', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d15-ws'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  const [m] = await settled(context, extensionId, tabId, 1);
  expect(m?.sources[0]?.url).toMatch(/^blob:http:\/\/a\.dlext\.test:\d+\//);
  expect(m?.sources[0]?.mime).toContain('avc1.64001f');
  await expect
    .poll(async () => (await media(context, extensionId, tabId))[0]?.sources[0]?.size)
    .toBeGreaterThan(1_000_000);
});

test("d11: the MSE player's session folds into the DASH Media", async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d11-number'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  await expect
    .poll(async () =>
      (await media(context, extensionId, tabId))[0]?.sources.some((x) => x.kind === 'mse'),
    )
    .toBe(true);
  expect(await media(context, extensionId, tabId)).toHaveLength(1);
});

test('d21: player-config media found without pressing play, manifests parsed', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d21'));
  await fixtureState(page);
  expect(await page.locator('video').count()).toBe(0);
  const tabId = await tabIdOf(serviceWorker, page);
  await settled(context, extensionId, tabId, 4);
  await expect
    .poll(async () =>
      (await media(context, extensionId, tabId))
        .filter((m) => m.kind !== 'file')
        .map((m) => m.renditions.length),
    )
    .toEqual([3, 3]);
  const list = await media(context, extensionId, tabId);
  expect(list.every((m) => m.sources[0]?.evidence.some((e) => e.via === 'config'))).toBe(true);
  const info = await capability<Record<string, string>>(
    context,
    extensionId,
    'detection.pageInfo',
    { tabId },
  );
  // The VideoObject's name beats the document title: it names the video, not the site.
  expect(info.data?.title).toBe('Fixture video');
  expect(info.data?.url).toBe(page.url());
});

test('d12: the EME request is recorded and the Media is Protected', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d12'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  await expect.poll(async () => (await media(context, extensionId, tabId))[0]?.drm).toBe(true);
  // Persisted (debounced) for a stopped worker to find.
  await expect
    .poll(() =>
      serviceWorker.evaluate(async (t) => {
        const v = (await chrome.storage.session.get(`detect:tab:${t}`))[`detect:tab:${t}`];
        return (v as { drmFrames?: number[] } | undefined)?.drmFrames;
      }, tabId),
    )
    .toEqual([0]);
});

test('hooks are invisible to page code', async ({ context, serviceWorker, fixtures }) => {
  expect(serviceWorker).toBeTruthy();
  const page = await context.newPage();
  await page.goto(fixtures.page('d1'));
  await fixtureState(page);
  const seen = await page.evaluate(() => [
    window.fetch.toString(),
    window.fetch.name,
    XMLHttpRequest.prototype.open.toString(),
    URL.createObjectURL.toString(),
    SourceBuffer.prototype.appendBuffer.length,
    Function.prototype.toString.toString(),
    Function.prototype.toString.name,
  ]);
  expect(seen).toEqual([
    'function fetch() { [native code] }',
    'fetch',
    'function open() { [native code] }',
    'function createObjectURL() { [native code] }',
    1,
    'function toString() { [native code] }',
    'toString',
  ]);
});
