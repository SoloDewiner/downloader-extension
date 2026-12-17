/// <reference types="chrome" />
// Plan 069 (owner, msg 065/066): "sometimes it downloads two files at the same time" — "Same file
// twice". One click must give one job and one file, however fast the clicks come.
import type { Job, Media } from '@downloader-extension/core';
import { expect, fixtureState, test } from './fixtures.ts';
import { call, finished, tabIdOf } from './helpers.ts';
import { expectClean } from './verify.ts';

test('the same download asked twice at once is one job and one file', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const since = Date.now();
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
  const input = { tabId, mediaId: media?.id };
  const [a, b] = await Promise.all([
    call<Job>(context, extensionId, 'downloads.start', input),
    call<Job>(context, extensionId, 'downloads.start', input),
  ]);
  expect(b.id).toBe(a.id);
  await finished(context, extensionId, a.id);
  const mine = (await call<Job[]>(context, extensionId, 'downloads.list')).filter(
    (j) => j.tabId === tabId,
  );
  expect(mine).toHaveLength(1);
  await expectClean({
    context,
    extensionId,
    serviceWorker,
    name: 'dup-api',
    jobIds: [a.id],
    since,
  });
});

test('a double-click on Download in the popup starts one download', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const since = Date.now();
  const page = await context.newPage();
  await page.goto(fixtures.page('d3-ts'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 420, height: 600 });
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
  const card = popup.getByTestId('media-card').first();
  await expect(card).toBeVisible({ timeout: 20_000 });
  await card.getByTestId('primary').dblclick();
  await card
    .getByTestId('primary')
    .click({ force: true })
    .catch(() => {});
  await expect(card.getByTestId('job-strip')).toContainText(/Saved/, { timeout: 60_000 });
  const mine = (await call<Job[]>(context, extensionId, 'downloads.list')).filter(
    (j) => j.tabId === tabId && j.createdAt >= since,
  );
  expect(mine).toHaveLength(1);
  await expectClean({
    context,
    extensionId,
    serviceWorker,
    name: 'dup-popup',
    jobIds: mine.map((j) => j.id),
    since,
  });
});
