/// <reference types="chrome" />
// Plan 053 (owner, msg 018): "test the different states for the kinds of sources … take
// screenshots for every scenario and examine them". One walk per kind of source, through the
// real popup: open → all options → every mode, file type and choice clicked → popup closed and
// reopened → the action pressed → its end state. After every step the popup must still be in
// place (helpers.popupIntact), no page error may have happened, and a screenshot is kept under
// test-results/screens/scn-<source>-<step>.png for the agent to read.

import type { Job, Media } from '@downloader-extension/core';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { expect, fixtureState, shoot, test } from './fixtures.ts';
import { call, popupIntact, tabIdOf } from './helpers.ts';
import { expectClean } from './verify.ts';

interface Scenario {
  id: string;
  what: string;
  /** How the walk should end: the job strip's text. */
  ends?: RegExp;
  /** Nothing can be saved (DRM): the card must say so and offer no action. */
  blocked?: boolean;
  /** A recording: let it run this long, then Stop & save. */
  stopAfter?: number;
  /** The fixture page, when it is not the id. */
  page?: string;
  /** Settings this walk needs; reset afterwards. */
  settings?: Record<string, unknown>;
  /** The card to walk, by its text (default: the first). */
  pick?: string;
  /** Walk the filter bar first: kind chips, size, the hidden list (plan 058). */
  filters?: boolean;
  /** End with "Subtitles only" instead of the main action (plan 060). */
  subtitlesOnly?: boolean;
}

const SCENARIOS: Scenario[] = [
  { id: 'd1-mirrors', what: 'a plain MP4 file with mirrors', ends: /Saved/ },
  { id: 'd2', what: 'files disguised as images/scripts', ends: /Saved/ },
  { id: 'd3-ts', what: 'HLS, one quality', ends: /Saved/ },
  { id: 'd4', what: 'HLS, several qualities, two languages, subtitles', ends: /Saved/ },
  { id: 'd5', what: 'HLS, AES-128 encrypted', ends: /Saved/ },
  { id: 'd9', what: 'live HLS', ends: /Saved/, stopAfter: 6000 },
  { id: 'd11-number', what: 'DASH', ends: /Saved/ },
  { id: 'd12', what: 'DRM-protected DASH', blocked: true },
  { id: 'd13', what: 'Smooth Streaming', ends: /Saved/ },
  { id: 'd15-fetch', what: 'a player that streams in pieces (recorded)', ends: /Saved/ },
  { id: 'd17', what: 'video drawn on a canvas (captured)', ends: /Saved/, stopAfter: 5000 },
  { id: 'd20', what: 'embeds, shadow DOM and lazy players', ends: /Saved/ },
  // Plan 061: the kinds added by 057–060.
  {
    id: 'd1-filters',
    page: 'd1',
    what: 'the filter bar walked, then a file saved',
    ends: /Saved/,
    filters: true,
  },
  {
    id: 'x-images',
    what: 'a large image (page images on)',
    ends: /Saved/,
    settings: { detection: { pageImages: true } },
    pick: 'A test photo',
  },
  { id: 'x-tracks', what: 'a <track> subtitle file', ends: /Saved/, pick: 'Subtitles · English' },
  {
    id: 'd4-subs',
    page: 'd4',
    what: 'HLS subtitles saved on their own',
    ends: /Saved/,
    subtitlesOnly: true,
  },
];

async function open(
  t: { context: BrowserContext; extensionId: string },
  tabId: number,
  errors: string[],
): Promise<Page> {
  const popup = await t.context.newPage();
  popup.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  popup.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 200)}`);
  });
  await popup.setViewportSize({ width: 420, height: 600 });
  await popup.goto(`chrome-extension://${t.extensionId}/popup.html?tabId=${tabId}`);
  return popup;
}

for (const sc of SCENARIOS)
  test(`${sc.id}: ${sc.what}`, async ({ context, extensionId, serviceWorker, fixtures }) => {
    test.setTimeout(150_000);
    const t = { context, extensionId, serviceWorker: serviceWorker as Worker, fixtures };
    if (sc.settings) await call(context, extensionId, 'settings.update', sc.settings);
    try {
      await walk(sc, t);
    } finally {
      if (sc.settings) await call(context, extensionId, 'settings.reset');
    }
  });

async function walk(
  sc: Scenario,
  t: {
    context: BrowserContext;
    extensionId: string;
    serviceWorker: Worker;
    fixtures: { page: (id: string) => string };
  },
) {
  const { context, serviceWorker, fixtures } = t;
  const errors: string[] = [];
  const steps: string[] = [];
  const since = Date.now();
  const page = await context.newPage();
  await page.goto(fixtures.page(sc.page ?? sc.id));
  await fixtureState(page).catch(() => {});
  const tabId = await tabIdOf(serviceWorker, page);
  // A canvas player is only found after it has drawn for a while — and a tab in the
  // background stops drawing, so it gets its seconds in front first (a real popup never
  // hides the tab).
  if (sc.id === 'd17') await page.waitForTimeout(4000);
  let popup = await open(t, tabId, errors);
  const step = async (name: string) => {
    await popup.waitForTimeout(260);
    await popupIntact(popup, `(${sc.id}: ${name})`);
    steps.push(name);
    await shoot(popup, `scn-${sc.id}-${String(steps.length).padStart(2, '0')}-${name}`);
  };
  const cards = sc.pick
    ? popup.getByTestId('media-card').filter({ hasText: sc.pick })
    : popup.getByTestId('media-card');
  await expect(cards.first()).toBeVisible({ timeout: 20_000 });
  await step('open');

  if (sc.filters) {
    const bar = popup.getByTestId('filter-bar');
    await expect(bar).toBeVisible();
    for (const chip of await bar.locator('[data-testid^="filter-"][aria-pressed]').all()) {
      await chip.click();
      await popupIntact(popup, `(${sc.id}: chip off)`);
      await chip.click();
      await popupIntact(popup, `(${sc.id}: chip on)`);
    }
    const size = bar.getByTestId('filter-size');
    await size.selectOption('0');
    await expect(bar.getByTestId('filter-hidden')).toHaveCount(0);
    await step('filters-size-off');
    await size.selectOption('1024');
    await bar.getByTestId('filter-hidden').click();
    await expect(popup.getByTestId('hidden-by').first()).toBeVisible();
    await step('filters-hidden-shown');
    await bar.getByTestId('filter-hidden').click();
    await expect(popup.getByTestId('hidden-by')).toHaveCount(0);
    await step('filters-back');
  }

  if (sc.blocked) {
    await expect(cards.first()).toContainText('Protected (DRM)');
    await expect(cards.first().getByTestId('primary')).toHaveCount(0);
    console.log(`SCENARIO ${sc.id}: blocked as it should be | steps ${steps.join(' > ')}`);
    expect(errors).toEqual([]);
    await expectClean({ ...t, name: `scn-${sc.id}`, jobIds: [], since });
    return;
  }

  let card = cards.first();
  const verb = (await card.getAttribute('data-action')) ?? '';
  // Every choice the card offers, clicked one after another; the popup must survive each.
  await card.getByTestId('expand').click();
  await step('options');
  const panelClicks = async (labels: string[]) => {
    for (const label of labels) {
      const el = card.getByText(label, { exact: true });
      if (!(await el.count())) continue;
      await el.first().click();
      await popupIntact(popup, `(${sc.id}: after “${label}”)`);
    }
  };
  await panelClicks(['Video only', 'MKV', 'MP4', 'WebM', 'Automatic']);
  if (await card.getByText('Audio only', { exact: true }).count()) {
    await panelClicks(['Audio only', 'MP3', 'Opus', 'M4A']);
    await step('audio-only');
    await panelClicks(['Automatic', 'Video + sound']);
  }
  for (const more of await card.getByRole('button', { name: /^All \d+ / }).all()) {
    await more.click();
    await popupIntact(popup, `(${sc.id}: list unfolded)`);
  }
  const rows = card.locator('label:has(input[type="radio"]), label:has(input[type="checkbox"])');
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    const row = rows.nth(i);
    if (!(await row.isVisible())) continue;
    await row.click();
    await popupIntact(popup, `(${sc.id}: choice row ${i + 1} of ${n})`);
  }
  await step('every-choice-clicked');
  // Back to the defaults a person would most likely leave: video with sound, first quality.
  await panelClicks(['Video + sound', 'Automatic']);
  // A plain file names its Automatic "As it is (MOV)".
  const asIs = card.getByText(/^As it is/);
  if (await asIs.count()) await asIs.first().click();
  if (await card.getByText('Ask me where to save this one').count()) {
    const ask = card.getByRole('checkbox', { name: /Ask me where/ });
    if (await ask.isChecked()) await card.getByText('Ask me where to save this one').click();
  }

  // Closed and opened again: the same card is still open (plan 052).
  await popup.waitForTimeout(300);
  await popup.close();
  popup = await open(t, tabId, errors);
  card = (
    sc.pick
      ? popup.getByTestId('media-card').filter({ hasText: sc.pick })
      : popup.getByTestId('media-card')
  ).first();
  await expect(card.getByTestId('expand')).toHaveAttribute('aria-expanded', 'true');
  await step('reopened');

  // The action.
  if (sc.subtitlesOnly) {
    const only = card.getByTestId('subtitles-only');
    if (await only.isDisabled()) await card.getByText('English', { exact: true }).last().click();
    await expect(only).toBeEnabled();
    await only.click();
  } else {
    const confirm = card.getByTestId('confirm');
    await expect(confirm).toBeInViewport();
    await confirm.click();
  }
  const strip = card.getByTestId('job-strip');
  await expect(strip).toBeVisible({ timeout: 20_000 });
  // The progress is where the person is looking: choices folded, strip on screen (plan 054).
  await expect(strip).toBeInViewport();
  await expect(card.getByTestId('expand')).toHaveAttribute('aria-expanded', 'false');
  await step('started');
  if (sc.stopAfter) {
    await popup.waitForTimeout(sc.stopAfter);
    const stop = strip.getByRole('button', { name: 'Stop & save' });
    if (await stop.count()) {
      await step('recording');
      await stop.click();
    }
  }
  if (sc.ends) await expect(strip).toContainText(sc.ends, { timeout: 90_000 });
  await step('ended');
  await expect(strip.getByTestId('open-file')).toBeVisible();
  // The defaults were put back before the action: nothing may have been converted.
  if (!sc.subtitlesOnly) await expect(strip).not.toContainText('another file type');
  console.log(
    `SCENARIO ${sc.id} (${verb}): ${(await strip.textContent())?.slice(0, 120)} | steps ${steps.join(' > ')} | errors ${errors.length}`,
  );
  expect(errors).toEqual([]);
  // Plan 074: outputs, extension state, browser state.
  const jobIds = (await call<Job[]>(context, t.extensionId, 'downloads.list'))
    .filter((j) => j.tabId === tabId && j.createdAt >= since)
    .map((j) => j.id);
  expect(jobIds).toHaveLength(1);
  const media = await call<Media[]>(context, t.extensionId, 'detection.listMedia', { tabId });
  const r = await expectClean({
    ...t,
    name: `scn-${sc.id}`,
    jobIds,
    since,
    media,
    allowReload: verb === 'record',
  });
  console.log(`VERIFY ${sc.id}: ${JSON.stringify(r.files)} chrome ${r.chrome.length}`);
}
