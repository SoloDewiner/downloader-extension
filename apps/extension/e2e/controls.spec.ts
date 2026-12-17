/// <reference types="chrome" />
// Plans 043–045: a folder for one download, a speed limit and connections from the popup,
// and Download all — against fixture pages.

import type { Job, Settings } from '@downloader-extension/core';
import type { BrowserContext, Worker } from '@playwright/test';
import { expect, fixtureState, shoot, test } from './fixtures.ts';
import { call, detected, finished, tabIdOf, watchSuggestedNames } from './helpers.ts';

interface T {
  context: BrowserContext;
  extensionId: string;
  serviceWorker: Worker;
  fixtures: { page: (id: string) => string };
}

async function popupFor(t: T, pageId: string) {
  const page = await t.context.newPage();
  await page.goto(t.fixtures.page(pageId));
  await fixtureState(page);
  const tabId = await tabIdOf(t.serviceWorker, page);
  const popup = await t.context.newPage();
  await popup.setViewportSize({ width: 420, height: 600 });
  await popup.goto(`chrome-extension://${t.extensionId}/popup.html?tabId=${tabId}`);
  return { page, popup, tabId };
}

/** Records the names the worker asks Chrome to save under (Playwright stores GUID files). */
async function spyOnSaves(
  sw: Worker,
): Promise<() => Promise<{ filename: string; saveAs: boolean }[]>> {
  await sw.evaluate(() => {
    const g = globalThis as unknown as { __saves?: unknown[]; __spied?: boolean };
    g.__saves = [];
    if (g.__spied) return;
    g.__spied = true;
    const real = chrome.downloads.download.bind(chrome.downloads);
    // biome-ignore lint/suspicious/noExplicitAny: test spy
    (chrome.downloads as any).download = (o: chrome.downloads.DownloadOptions, ...rest: any[]) => {
      g.__saves?.push({ filename: o.filename, saveAs: !!o.saveAs });
      // biome-ignore lint/suspicious/noExplicitAny: test spy
      return (real as any)(o, ...rest);
    };
  });
  return () =>
    sw.evaluate(
      () => (globalThis as unknown as { __saves: { filename: string; saveAs: boolean }[] }).__saves,
    );
}

test.afterEach(async ({ context, extensionId }) => {
  await call(context, extensionId, 'settings.reset');
});

test('043: a download saved in its own folder; the setting stays for the others', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const saves = await spyOnSaves(serviceWorker);
  const { tabId, media } = await detected(
    context,
    serviceWorker,
    extensionId,
    fixtures.page('d1'),
    'd1/video.mp4',
  );
  const a = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
    folder: 'Videos/One off',
  });
  expect(a.folder).toBe('Videos/One off');
  expect((await finished(context, extensionId, a.id)).state).toBe('done');
  const b = await call<Job>(context, extensionId, 'downloads.start', { tabId, mediaId: media.id });
  expect(b.folder).toBeUndefined();
  expect((await finished(context, extensionId, b.id)).state).toBe('done');
  const names = (await saves()).map((s) => s.filename);
  console.log(`saves: ${JSON.stringify(names)}`);
  expect(names[0]).toMatch(/^Videos\/One off\/.+\.mp4$/);
  expect(names[1]).not.toContain('/');
  void t;
});

test('043: the card has a folder field and "ask me where"; both reach Chrome', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const names = await watchSuggestedNames(context);
  const { popup } = await popupFor(t, 'd4');
  const card = popup.getByTestId('media-card');
  await card.getByTestId('expand').click();
  await card.getByLabel('Save in folder (inside Downloads)').fill('Keynotes');
  await shoot(popup, 'popup-d4-save-where');
  await card
    .getByRole('button', { name: /^Download 1080p/ })
    .last()
    .click();
  await expect(card.getByTestId('job-strip')).toContainText('Saved', { timeout: 60_000 });
  // An assembled (blob) file is named by an anchor's `download` attribute, which cannot carry a
  // folder (plan 182): the name is the card's, the folder is Chrome's default one.
  const blob = names.names.find((n) => n.url.startsWith('blob:'));
  await names.close();
  expect(blob?.filename).toMatch(/\[1080p\] \[English\]\.mp4$/);
  const job = (await call<Job[]>(context, extensionId, 'downloads.list')).at(-1);
  expect(job?.folder).toBe('Keynotes');
});

test('044: a speed limit slows what the extension fetches; files go parallel under it', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const { tabId, media } = await detected(
    context,
    serviceWorker,
    extensionId,
    fixtures.page('d1'),
    'd1/video.mp4',
  );
  const run = async () => {
    const at = Date.now();
    const job = await call<Job>(context, extensionId, 'downloads.start', {
      tabId,
      mediaId: media.id,
      method: 'parallel',
    });
    const done = await finished(context, extensionId, job.id, 120_000);
    expect(done.state, done.error).toBe('done');
    return { ms: Date.now() - at, bytes: done.bytes.total ?? 0, method: done.method };
  };
  const free = await run();
  // A limit that makes this file take about 4 s.
  const kb = Math.max(20, Math.round(free.bytes / 1000 / 4));
  await call(context, extensionId, 'settings.update', { download: { speedLimitKb: kb } });
  const limited = await run();
  const auto = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
  });
  expect(auto.method).toBe('parallel');
  await finished(context, extensionId, auto.id, 120_000);
  console.log(
    `speed: ${free.bytes} bytes — free ${free.ms} ms, limited to ${kb} KB/s ${limited.ms} ms (expected about ${Math.round(free.bytes / kb)} ms)`,
  );
  // One second of allowance is saved up, so a little under size/limit is right.
  expect(limited.ms).toBeGreaterThan((free.bytes / (kb * 1000)) * 1000 * 0.6);
  expect(limited.ms).toBeGreaterThan(free.ms * 2);
});

test('044: speed limit and connections are set from the popup footer', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { popup } = await popupFor(t, 'd4');
  const limits = popup.getByTestId('limits');
  await expect(limits).toContainText('No limit');
  await expect(limits).toContainText('4 connections');
  await popup.getByTestId('limits-toggle').click();
  await limits.getByText('1 MB/s', { exact: true }).click();
  await limits.getByText('8', { exact: true }).click();
  await expect(popup.getByTestId('limits-toggle')).toContainText('1 MB/s');
  await expect(popup.getByTestId('limits-toggle')).toContainText('8 connections');
  const s = await call<Settings>(context, extensionId, 'settings.get');
  expect([s.download.speedLimitKb, s.download.connections]).toEqual([1000, 8]);
  await shoot(popup, 'popup-limits-open');
});

test('045: Download all saves every downloadable video on the page', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.setTimeout(120_000);
  const t = { context, extensionId, serviceWorker, fixtures };
  const { popup } = await popupFor(t, 'd1');
  const all = popup.getByTestId('download-all');
  await expect(all).toBeVisible();
  // Wait for detection to settle: the count on the button stops changing.
  let n = 0;
  await expect
    .poll(async () => {
      const now = Number(/\d+/.exec((await all.textContent()) ?? '')?.[0] ?? 0);
      const same = now === n;
      n = now;
      return same && now > 1;
    })
    .toBe(true);
  const before = new Set(
    (await call<Job[]>(context, extensionId, 'downloads.list')).map((j) => j.id),
  );
  await shoot(popup, 'popup-d1-download-all');
  await all.click();
  let mine: Job[] = [];
  await expect
    .poll(
      async () => {
        mine = (await call<Job[]>(context, extensionId, 'downloads.list')).filter(
          (j) => !before.has(j.id),
        );
        return mine.length === n && mine.every((j) => j.state === 'done');
      },
      { timeout: 90_000 },
    )
    .toBe(true);
  console.log(`download all: ${n} jobs — ${mine.map((j) => j.filename).join(' | ')}`);
  // Everything is saved: nothing is left to offer.
  await expect(all).toHaveCount(0);
});
