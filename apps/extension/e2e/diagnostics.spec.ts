/// <reference types="chrome" />
// Plan 068: the diagnostics log as a debugging tool — detection, the click, the job's route,
// every Chrome download and Chrome's changes to it, tied together by ids; why a find is hidden;
// page errors; traces only when asked for; nothing when off; the Downloads page's filters,
// expandable rows and the full export.
import { readFileSync } from 'node:fs';
import type { DiagEvent, Job, Media } from '@downloader-extension/core';
import { expect, fixtureState, shoot, test } from './fixtures.ts';
import { call, finished, tabIdOf } from './helpers.ts';

type Ctx = Parameters<typeof call>[0];

const log = (context: Ctx, extensionId: string) =>
  call<DiagEvent[]>(context, extensionId, 'library.diagnostics', { limit: 2000 });

test('one download leaves a chain: found → clicked → route → Chrome #id → complete → done', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d1-mirrors'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  let media: Media | undefined;
  await expect
    .poll(async () => {
      media = (await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId }))[0];
      return media?.sources.length ?? 0;
    })
    .toBe(2);
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media?.id,
  });
  const done = await finished(context, extensionId, job.id);

  let events: DiagEvent[] = [];
  await expect
    .poll(async () => {
      events = await log(context, extensionId);
      return events.some((e) => e.jobId === job.id && e.type === 'done');
    })
    .toBe(true);
  const found = events.find(
    (e) => e.type === 'media-new' && e.tabId === tabId && e.mediaId === media?.id,
  );
  expect(found?.area).toBe('detect');
  expect((found?.data as { sources?: unknown[] } | undefined)?.sources).toHaveLength(2);

  const click = events.find((e) => e.type === 'action' && e.jobId === job.id && e.area === 'popup');
  expect(click?.detail).toBe('downloads.start');
  expect(click?.mediaId).toBe(media?.id);

  const start = events.find((e) => e.type === 'start' && e.jobId === job.id);
  expect(start?.detail).toBeTruthy(); // why this route
  expect((start?.data as { source?: { url: string } } | undefined)?.source?.url).toContain(
    '/gone/',
  );

  // Every chrome.downloads call for the job, with its id, and Chrome's own record of it.
  const saves = events.filter((e) => e.type === 'save' && e.jobId === job.id);
  expect(saves.length).toBeGreaterThan(0);
  const last = saves.reduce((a, b) => (a.at >= b.at ? a : b));
  expect(last.downloadId).toBe(done.downloadId);
  // Written half a second after Chrome's onCreated, once "ours" is known.
  await expect
    .poll(async () => {
      events = await log(context, extensionId);
      return events.some((e) => e.type === 'chrome-created' && e.downloadId === done.downloadId);
    })
    .toBe(true);
  const created = events.find(
    (e) => e.type === 'chrome-created' && e.downloadId === done.downloadId,
  );
  expect(created?.data).toMatchObject({ ours: true });
  expect(
    events.some(
      (e) =>
        e.type === 'chrome-changed' &&
        e.downloadId === done.downloadId &&
        (e.data as { state?: string }).state === 'complete',
    ),
  ).toBe(true);
  // No cookies or auth ever.
  expect(JSON.stringify(events)).not.toMatch(/cookie|authorization/i);
});

test('a hidden find says which filter hid it; traces only with the verbose log; off writes nothing', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d1'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  await expect
    .poll(async () =>
      (await log(context, extensionId)).some((e) => e.type === 'media-hidden' && e.tabId === tabId),
    )
    .toBe(true);
  const hidden = (await log(context, extensionId)).find(
    (e) => e.type === 'media-hidden' && e.tabId === tabId,
  );
  expect(hidden?.detail).toBe('hidden by the size filter');
  expect((await log(context, extensionId)).some((e) => e.type === 'sniff')).toBe(false);

  await call(context, extensionId, 'settings.update', { diagnostics: { traces: true } });
  try {
    await page.reload();
    await fixtureState(page);
    await expect
      .poll(async () =>
        (await log(context, extensionId)).some((e) => e.type === 'sniff' && e.tabId === tabId),
      )
      .toBe(true);
  } finally {
    await call(context, extensionId, 'settings.update', { diagnostics: { traces: false } });
  }

  await call(context, extensionId, 'settings.update', { diagnostics: { enabled: false } });
  try {
    await page.waitForTimeout(300);
    const before = (await log(context, extensionId))[0]?.id ?? 0;
    await page.reload();
    await fixtureState(page);
    await page.waitForTimeout(1500);
    const after = await log(context, extensionId);
    expect(after.filter((e) => (e.id ?? 0) > before && e.tabId === tabId)).toEqual([]);
  } finally {
    await call(context, extensionId, 'settings.update', { diagnostics: { enabled: true } });
  }
});

test('Downloads page: page errors logged; area chips filter; a row opens its facts; Export all', async ({
  context,
  extensionId,
}) => {
  const manager = await context.newPage();
  await manager.setViewportSize({ width: 1180, height: 800 });
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
  // An uncaught error of an extension page reaches the log through the worker.
  await manager.evaluate(() => {
    setTimeout(() => {
      throw new Error('diag-probe-068');
    });
  });
  await expect
    .poll(async () =>
      (await log(context, extensionId)).find((e) => e.detail?.includes('diag-probe-068')),
    )
    .toMatchObject({ area: 'error', type: 'error', detail: 'downloads page: diag-probe-068' });

  await manager.getByRole('tab', { name: 'Diagnostics' }).click();
  const rows = manager.getByTestId('diag-row');
  await expect(rows.filter({ hasText: 'diag-probe-068' })).toHaveCount(1);
  // Errors switched off → its row goes; on → back.
  await manager.getByTestId('diag-area-error').click();
  await expect(rows.filter({ hasText: 'diag-probe-068' })).toHaveCount(0);
  await manager.getByTestId('diag-area-error').click();
  const probe = rows.filter({ hasText: 'diag-probe-068' });
  await probe.click();
  await expect(manager.getByTestId('diag-data')).toContainText('"stack"');
  await shoot(manager, 'diagnostics-expanded');

  const [download] = await Promise.all([
    manager.waitForEvent('download'),
    manager.getByTestId('export').click(),
  ]);
  const path = await download.path();
  const report = JSON.parse(readFileSync(path, 'utf8')) as {
    build: { versionName: string };
    events: DiagEvent[];
    settings: unknown;
    jobs: unknown[];
  };
  expect(report.build.versionName).toMatch(/-dev$/);
  expect(report.events.some((e) => e.detail?.includes('diag-probe-068'))).toBe(true);
  expect(report.settings).toBeTruthy();
  expect(Array.isArray(report.jobs)).toBe(true);
});
