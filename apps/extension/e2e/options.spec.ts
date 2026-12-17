/// <reference types="chrome" />
// Plan 014: the settings page — Advanced folds, search into folds, Save/Discard, persistence,
// per-site rules, reset — and that a saved setting changes what a download does.
import type { Job, Media, Settings } from '@downloader-extension/core';
import { expect, fixtureState, shoot, test } from './fixtures.ts';
import { call, finished, tabIdOf } from './helpers.ts';

test.afterEach(async ({ context, extensionId }) => {
  await call(context, extensionId, 'settings.reset');
});

test('folds, search, save, persistence, discard, reset', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  // Advanced is collapsed until asked; its row is hidden.
  const retries = page.locator('[data-setting="download.retries"]');
  await expect(retries).toBeHidden();
  await page.locator('[data-group="Engine"]').getByTestId('advanced').click();
  await expect(retries).toBeVisible();
  // Search matches help text and opens the fold.
  await page.reload();
  await page.getByLabel('Search settings').fill('Retry-After');
  await expect(page.locator('[data-setting="download.retries"]')).toBeVisible();
  await page.getByLabel('Search settings').fill('');
  // Change two settings; nothing is stored until Save.
  await page.locator('[data-setting="download.oneClick"]').getByText('Best quality now').click();
  await page.locator('[data-setting="download.folder"]').getByRole('textbox').fill('Videos/Test');
  await expect(page.getByTestId('savebar')).toBeVisible();
  expect((await call<Settings>(context, extensionId, 'settings.get')).download.oneClick).toBe(
    'ask',
  );
  await shoot(page, 'options-unsaved');
  await page.getByTestId('save').click();
  await expect(page.getByTestId('savebar')).toBeHidden();
  const s = await call<Settings>(context, extensionId, 'settings.get');
  expect(s.download.oneClick).toBe('best');
  expect(s.download.folder).toBe('Videos/Test');
  await page.reload();
  await expect(page.locator('[data-setting="download.folder"]').getByRole('textbox')).toHaveValue(
    'Videos/Test',
  );
  // Discard drops a change.
  await page.locator('[data-setting="download.defaultMode"]').getByText('Audio only').click();
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByTestId('savebar')).toBeHidden();
  // Reset puts everything back.
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('tab', { name: 'About & data' }).click();
  await page.getByTestId('reset').click();
  await expect
    .poll(async () => (await call<Settings>(context, extensionId, 'settings.get')).download.folder)
    .toBe('');
});

test('a saved folder and a site rule change what a download does', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  await call(context, extensionId, 'settings.update', {
    download: { folder: 'downloader-extension-test' },
    sites: { 'a.dlext.test': { directMethod: 'parallel' } },
  });
  const page = await context.newPage();
  await page.goto(fixtures.page('d1'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  let media: Media | undefined;
  await expect
    .poll(async () => {
      media = (await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId })).find(
        (m) => m.sources[0]?.url.endsWith('/d1/video.mp4'),
      );
      return !!media;
    })
    .toBe(true);
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media?.id,
  });
  expect(job.method).toBe('parallel');
  const done = await finished(context, extensionId, job.id);
  // Under Playwright, Chrome stores downloads under GUID names (learnings/005), so the folder
  // isn't in the path here: inFolder() is unit-tested in core.
  expect(done.state).toBe('done');
});

test('settings.update cleans what it is given', async ({ context, extensionId }) => {
  const s = await call<Settings>(context, extensionId, 'settings.update', {
    download: { connections: 99, bogus: true },
    nonsense: { x: 1 },
  });
  expect(s.download.connections).toBe(16);
  expect((s.download as unknown as Record<string, unknown>).bogus).toBeUndefined();
});

// Plan 090/091: Settings → Detection → Instagram → "On profile pages", three choices, saved.
test('Instagram profile pages: the three choices are in Settings and save', async ({
  context,
  extensionId,
}) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.getByRole('tab', { name: 'Detection' }).click();
  const row = page.locator('[data-setting="detection.instagramProfile"]');
  await row.scrollIntoViewIfNeeded();
  await expect(row).toContainText('On profile pages');
  for (const label of ['Name preloaded clips', 'Hide them', 'List every post'])
    await expect(row.getByText(label, { exact: true })).toBeVisible();
  await row.getByText('List every post', { exact: true }).click();
  // The save bar that just appeared must not cover the tab's last row.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const rowBox = await row.boundingBox();
  const barBox = await page.getByTestId('savebar').boundingBox();
  expect((rowBox?.y ?? 0) + (rowBox?.height ?? 0)).toBeLessThanOrEqual(barBox?.y ?? 0);
  await shoot(page, 'options-detection-instagram');
  await page.getByTestId('save').click();
  await expect(page.getByTestId('savebar')).toBeHidden();
  expect(
    (await call<Settings>(context, extensionId, 'settings.get')).detection.instagramProfile,
  ).toBe('list');
});

test('139: the Player tab and a wildcard site rule for the look-ahead save', async ({
  context,
  extensionId,
}) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.getByRole('tab', { name: 'Player' }).click();
  await expect(page.locator('[data-setting="playback.keepBuffered"]')).toBeVisible();
  await page
    .locator('[data-setting="playback.prefetchUnit"]')
    .getByText('Percent of the film')
    .click();
  await page.locator('[data-setting="playback.prefetch"]').getByRole('textbox').fill('40');
  await shoot(page, 'options-player-tab');
  await page.getByTestId('save').click();
  const s = await call<Settings>(context, extensionId, 'settings.get');
  expect(s.playback).toMatchObject({ prefetchUnit: 'percent', prefetch: 40, keepBuffered: true });

  // A site rule by wildcard: 90 seconds on *.example.com.
  await page.getByRole('tab', { name: 'Sites' }).click();
  await page.getByPlaceholder(/animeheaven/).fill('*.example.com');
  await page.getByRole('button', { name: 'Add' }).click();
  const rule = page.locator('[data-site="*.example.com"]');
  await expect(rule).toBeVisible();
  await rule.getByTestId('site-prefetch').getByText('Seconds').click();
  await rule.getByTestId('site-prefetch').getByRole('textbox').fill('90');
  await shoot(page, 'options-sites-wildcard');
  await page.getByTestId('save').click();
  await expect
    .poll(
      async () =>
        (await call<Settings>(context, extensionId, 'settings.get')).sites['*.example.com'],
    )
    .toEqual({ prefetchUnit: 'seconds', prefetch: 90 });
});
