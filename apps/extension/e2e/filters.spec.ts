/// <reference types="chrome" />
// Plans 057 + 058 (owner msg 023/024): detection filters. Defaults hide files under 1 MB and
// ad servers; the popup's bar shows the kinds on the page, the size, and what is hidden; the
// view changes per tab, "Save as default" writes Settings; Settings → Detection reaches the
// popup and the toolbar count.
import type { Media } from '@downloader-extension/core';
import { expect, fixtureState, shoot, test } from './fixtures.ts';
import { call, tabIdOf } from './helpers.ts';

interface T {
  context: import('@playwright/test').BrowserContext;
  serviceWorker: import('@playwright/test').Worker;
  extensionId: string;
  fixtures: { page: (id: string) => string };
}

async function openD1(t: Pick<T, 'context' | 'serviceWorker' | 'extensionId' | 'fixtures'>) {
  const page = await t.context.newPage();
  await page.goto(t.fixtures.page('d1'));
  await fixtureState(page);
  const tabId = await tabIdOf(t.serviceWorker, page);
  // Every file on the page detected (8), whatever the filters show.
  let medias: Media[] = [];
  await expect
    .poll(
      async () => {
        medias = await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', { tabId });
        return medias.length;
      },
      { timeout: 15_000 },
    )
    .toBeGreaterThanOrEqual(8);
  const popup = await t.context.newPage();
  await popup.setViewportSize({ width: 420, height: 600 });
  await popup.goto(`chrome-extension://${t.extensionId}/popup.html?tabId=${tabId}`);
  const small = medias.filter((m) => (m.sources[0]?.size ?? Infinity) < 1024 * 1024).length;
  return { page, popup, tabId, medias, small };
}

const badge = (t: Pick<T, 'serviceWorker'>, tabId: number) =>
  t.serviceWorker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);

test('defaults hide files under 1 MB; the bar shows them again, with why', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const t: T = { context, serviceWorker, extensionId, fixtures };
  const { popup, medias, small, tabId } = await openD1(t);
  expect(small).toBeGreaterThan(0);
  const cards = popup.getByTestId('media-card');
  await expect(cards).toHaveCount(medias.length - small);
  await expect.poll(() => badge(t, tabId)).toBe(String(medias.length - small));
  const bar = popup.getByTestId('filter-bar');
  await expect(bar).toBeVisible();
  await expect(bar.getByTestId('filter-video')).toHaveAttribute('aria-pressed', 'true');
  await expect(bar.getByTestId('filter-audio')).toBeVisible();
  await expect(bar.getByTestId('filter-size')).toHaveValue('1024');
  await expect(bar.getByTestId('filter-hidden')).toHaveText(`${small} hidden`);
  await shoot(popup, 'filters-default');

  await bar.getByTestId('filter-hidden').click();
  await expect(cards).toHaveCount(medias.length);
  await expect(popup.getByTestId('hidden-by')).toHaveCount(small);
  await expect(popup.getByTestId('hidden-by').first()).toHaveText('Small file');
  await shoot(popup, 'filters-show-hidden');
  await bar.getByTestId('filter-hidden').click();
  await expect(cards).toHaveCount(medias.length - small);
});

test('kind chips and the size chip change this tab only; Save as default writes Settings', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const t: T = { context, serviceWorker, extensionId, fixtures };
  try {
    const { popup, page, medias, small } = await openD1(t);
    const cards = popup.getByTestId('media-card');
    const bar = popup.getByTestId('filter-bar');
    const isAudio = (m: Media) => /\.(mp3|m4a|ogg)$/.test(m.sources[0]?.url ?? '');
    const videos = medias.filter((m) => !isAudio(m)).length;

    // Any size: everything; then audio off: only videos.
    await bar.getByTestId('filter-size').selectOption('0');
    await expect(cards).toHaveCount(medias.length);
    await bar.getByTestId('filter-audio').click();
    await expect(bar.getByTestId('filter-audio')).toHaveAttribute('aria-pressed', 'false');
    await expect(cards).toHaveCount(videos);
    await expect(bar.getByTestId('filter-save')).toBeVisible();
    await shoot(popup, 'filters-audio-off');

    // Reopened on the same tab and page: the view is remembered.
    const url = popup.url();
    await popup.close();
    const again = await t.context.newPage();
    await again.setViewportSize({ width: 420, height: 600 });
    await again.goto(url);
    await expect(again.getByTestId('media-card')).toHaveCount(videos);
    await expect(again.getByTestId('filter-size')).toHaveValue('0');

    // Settings are untouched until Save as default.
    let s = await call<{ detection: { minSizeKb: number; hideTypes: string[] } }>(
      t.context,
      t.extensionId,
      'settings.get',
    );
    expect(s.detection.minSizeKb).toBe(1024);
    await again.getByTestId('filter-save').click();
    await expect(again.getByTestId('filter-save')).toHaveCount(0);
    s = await call(t.context, t.extensionId, 'settings.get');
    expect(s.detection).toMatchObject({ minSizeKb: 0, hideTypes: ['audio'] });
    await page.close();

    // A fresh page now starts from the saved rules.
    const second = await openD1(t);
    await expect(second.popup.getByTestId('media-card')).toHaveCount(videos);
    expect(small).toBeGreaterThan(0);
  } finally {
    await call(t.context, t.extensionId, 'settings.reset');
  }
});

test('Settings → Detection: a hidden site and a site rule reach the popup and the badge', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const t: T = { context, serviceWorker, extensionId, fixtures };
  try {
    const options = await t.context.newPage();
    await options.goto(`chrome-extension://${t.extensionId}/options.html`);
    await options.getByRole('tab', { name: 'Detection' }).click();
    await expect(options.locator('[data-group="Filters"]')).toBeVisible();
    await options.locator('[data-setting="detection.minSizeKb"]').getByText('Show all').click();
    await options
      .locator('[data-setting="detection.hideExts"] textarea')
      .fill('webm\nmov\n\n  MKV ');
    await options.locator('[data-group="Filters"]').getByTestId('advanced').click();
    await expect(options.locator('[data-setting="detection.adHostList"] textarea')).toHaveValue(
      /doubleclick\.net/,
    );
    await shoot(options, 'filters-settings');
    await options.getByTestId('save').click();
    await expect
      .poll(
        async () =>
          (
            await call<{ detection: { hideExts: string[] } }>(
              t.context,
              t.extensionId,
              'settings.get',
            )
          ).detection.hideExts,
      )
      .toEqual(['webm', 'mov', 'mkv']);

    const { popup, medias, tabId } = await openD1(t);
    await expect(popup.getByTestId('media-card')).toHaveCount(medias.length - 3);
    await expect.poll(() => badge(t, tabId)).toBe(String(medias.length - 3));

    // A site rule turns filters off for that site: everything shows, and no bar; the open
    // popup follows the change without reopening.
    const host = new URL(t.fixtures.page('d1')).hostname;
    await call(t.context, t.extensionId, 'settings.update', {
      sites: { [host]: { filters: 'off' } },
    });
    await expect(popup.getByTestId('media-card')).toHaveCount(medias.length, { timeout: 10_000 });
    await expect.poll(() => badge(t, tabId)).toBe(String(medias.length));
    await expect(popup.getByTestId('filter-bar')).toHaveCount(0);
  } finally {
    await call(t.context, t.extensionId, 'settings.reset');
  }
});

// Found in the full gate: a popup opened while the worker restarts lost its settings call and
// listed everything unfiltered. Settings are retried and cards wait for them.
test('a popup opened as the worker restarts still applies the filters', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d1'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  let medias: Media[] = [];
  await expect
    .poll(async () => {
      medias = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
      return medias.length;
    })
    .toBeGreaterThanOrEqual(8);
  await new Promise((r) => setTimeout(r, 400)); // the registry's debounced write
  const small = medias.filter((m) => (m.sources[0]?.size ?? Infinity) < 1024 * 1024).length;
  const cdp = await context.newCDPSession(page);
  const { targetInfos } = await cdp.send('Target.getTargets');
  const sw = targetInfos.find((x) => x.type === 'service_worker' && x.url.includes(extensionId));
  await cdp.send('Target.closeTarget', { targetId: sw?.targetId ?? '' });
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 420, height: 600 });
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
  await expect(popup.getByTestId('filter-hidden')).toHaveText(`${small} hidden`, {
    timeout: 15_000,
  });
  await expect(popup.getByTestId('media-card')).toHaveCount(medias.length - small);
});

test('every kind switched off: "N hidden by your filters", and Show hidden brings them back', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const { popup, medias } = await openD1({ context, extensionId, serviceWorker, fixtures });
  const bar = popup.getByTestId('filter-bar');
  await expect(popup.getByTestId('media-card').first()).toBeVisible({ timeout: 15_000 });
  const on = bar.locator('[data-testid^="filter-"][aria-pressed="true"]');
  while (await on.count()) await on.first().click();
  await expect(popup.getByTestId('media-card')).toHaveCount(0);
  await expect(popup.getByText(`${medias.length} hidden by your filters`)).toBeVisible();
  await expect(popup.getByText(/Video, Audio switched off above/)).toBeVisible();
  await shoot(popup, 'filters-all-hidden');
  await popup.getByTestId('show-hidden').click();
  await expect(popup.getByTestId('media-card')).toHaveCount(medias.length);
  await expect(popup.getByTestId('hidden-by')).toHaveCount(medias.length);
});
