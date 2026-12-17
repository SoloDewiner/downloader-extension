/// <reference types="chrome" />
// Plan 012: the live popup against fixture pages — cards from real detection, one-click
// download, the expanded choices (HLS quality + audio language + subtitles), job progress.
import type { Job } from '@downloader-extension/core';
import { probe } from '@downloader-extension/fixtures';
import { expect, fixtureState, shoot, test } from './fixtures.ts';
import { call, detected, finished, tabIdOf } from './helpers.ts';

async function popupFor(
  t: {
    context: import('@playwright/test').BrowserContext;
    extensionId: string;
    serviceWorker: import('@playwright/test').Worker;
    fixtures: { page: (id: string) => string };
  },
  pageId: string,
) {
  const page = await t.context.newPage();
  await page.goto(t.fixtures.page(pageId));
  await fixtureState(page);
  const tabId = await tabIdOf(t.serviceWorker, page);
  const popup = await t.context.newPage();
  await popup.setViewportSize({ width: 420, height: 600 });
  await popup.goto(`chrome-extension://${t.extensionId}/popup.html?tabId=${tabId}`);
  return { page, popup, tabId };
}

/** The job started last (the list's order is not by age). */
async function newest(t: {
  context: import('@playwright/test').BrowserContext;
  extensionId: string;
}): Promise<Job> {
  const jobs = await call<Job[]>(t.context, t.extensionId, 'downloads.list');
  const job = [...jobs].sort((a, b) => b.createdAt - a.createdAt)[0] as Job;
  return finished(t.context, t.extensionId, job.id, 60_000);
}

test('popup lists the page title, loads fast, and opens with no errors', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const { popup } = await popupFor({ context, extensionId, serviceWorker, fixtures }, 'd1-mirrors');
  await expect(popup.getByTestId('media-card')).toHaveCount(1);
  await expect(popup.getByTestId('media-card')).toContainText('A Fixture Show! Episode 7');
  // Speed budget (plan 036): 100 ms to the first card is the desktop target; this container
  // runs on 2 capped, niced CPUs shared with Chromium, so CI allows more and logs the numbers.
  const speed = await popup.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
    const mark = (name: string) => performance.getEntriesByName(name)[0]?.startTime ?? Number.NaN;
    return {
      dcl: n.domContentLoadedEventEnd - n.startTime,
      response: n.responseEnd - n.startTime,
      script: mark('downloader-extension:script'),
      paint: mark('first-contentful-paint'),
      firstCard: mark('downloader-extension:first-card'),
    };
  });
  console.log(
    `popup response ${speed.response.toFixed(0)} ms, script ${speed.script.toFixed(0)} ms, DOMContentLoaded ${speed.dcl.toFixed(0)} ms, first paint ${speed.paint.toFixed(0)} ms, first card ${speed.firstCard.toFixed(0)} ms`,
  );
  expect(speed.dcl).toBeLessThan(250);
  expect(speed.firstCard).toBeLessThan(400);
  // The same number is kept for Settings → About, readable on a real desktop.
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await options.getByRole('tab', { name: 'About & data' }).click();
  await expect(options.getByTestId('popup-speed')).toContainText(
    `${Math.round(speed.firstCard)} ms`,
  );
});

test('quality row: 720p is picked on the card itself and that height is saved (plan 039)', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { popup } = await popupFor(t, 'd4');
  const card = popup.getByTestId('media-card');
  await expect(card).toHaveCount(1);
  // In plain sight: nothing was opened, and every quality is a visible, named button.
  await expect(card.getByTestId('expand')).toHaveAttribute('aria-expanded', 'false');
  const row = card.getByTestId('quality-row');
  await expect(row.getByTestId('quality')).toHaveText([/^1080p/, /^720p/, /^360p/]);
  await shoot(popup, 'popup-d4-quality-row');
  await row.getByRole('button', { name: /^Download 720p/ }).click();
  await expect(card.getByTestId('job-strip')).toContainText('Saved', { timeout: 60_000 });
  const job = await newest(t);
  const info = await probe(job.path ?? '');
  expect(info.streams.find((s) => s.type === 'video')?.height).toBe(720);
  expect(job.filename).toContain('[720p]');
  // Plan 046: the saved file can be opened or shown from the card.
  await expect(card.getByTestId('open-file')).toHaveText('Open file');
  await expect(card.getByTestId('show-file')).toHaveText('Show in folder');
});

test('Download asks first by default: it opens the choices, then saves what was chosen', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { popup } = await popupFor(t, 'd4');
  const card = popup.getByTestId('media-card');
  await expect(card.getByTestId('primary')).toContainText('choose first');
  const before = (await call<Job[]>(context, extensionId, 'downloads.list')).length;
  await card.getByTestId('primary').click();
  await expect(card.getByTestId('expand')).toHaveAttribute('aria-expanded', 'true');
  await expect(card.getByLabel('File name')).toBeVisible();
  // Nothing started yet (the card may still show an earlier download of this video).
  expect((await call<Job[]>(context, extensionId, 'downloads.list')).length).toBe(before);
  await card.getByText('720p', { exact: true }).last().click();
  await card
    .getByRole('button', { name: /Download 720p/ })
    .last()
    .click();
  await expect(card.getByTestId('job-strip')).toContainText('Saved', { timeout: 60_000 });
  const job = await newest(t);
  expect((await probe(job.path ?? '')).streams.find((s) => s.type === 'video')?.height).toBe(720);
});

// Plans 078/079, owner 2026-10-04 ("ask"): a direct file that comes in several qualities is not
// picked silently — Download opens the choices, each quality with its real size.
test('a file offered in several qualities asks first, and saves the one chosen', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { popup } = await popupFor(t, 'x-qualities');
  const card = popup.getByTestId('media-card');
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId('primary')).toContainText('choose first');
  const before = (await call<Job[]>(context, extensionId, 'downloads.list')).length;
  await card.getByTestId('primary').click();
  await expect(card.getByTestId('expand')).toHaveAttribute('aria-expanded', 'true');
  expect((await call<Job[]>(context, extensionId, 'downloads.list')).length).toBe(before);
  // Sizes are the files' own (asked from the server), not "about" a bitrate guess.
  const choices = card.locator('[data-part="choices"]').first();
  await expect(choices).toContainText('720p');
  await expect(choices).toContainText('360p');
  await expect(choices).toContainText(/\d MB|\d KB/);
  await expect(choices).not.toContainText('about');
  await shoot(popup, 'popup-file-qualities-asked');
  await card.getByText('360p', { exact: true }).last().click();
  await card
    .getByRole('button', { name: /Download 360p/ })
    .last()
    .click();
  await expect(card.getByTestId('job-strip')).toContainText('Saved', { timeout: 60_000 });
  const job = await newest(t);
  expect(job.filename).toBe('One file, two qualities [360p].mov');
});

test('with "Best quality now" one click downloads the best and the card shows it saved', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  await call(context, extensionId, 'settings.update', { download: { oneClick: 'best' } });
  const { popup } = await popupFor(t, 'd4');
  const card = popup.getByTestId('media-card');
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId('primary')).toContainText('1080p');
  await card.getByTestId('primary').click();
  await expect(card.getByTestId('job-strip')).toContainText('Saved', { timeout: 60_000 });
  const job = await newest(t);
  const info = await probe(job.path ?? '');
  expect(info.streams.find((s) => s.type === 'video')?.height).toBe(1080);
  await shoot(popup, 'popup-d4-saved');
  await call(context, extensionId, 'settings.reset');
});

test('expanded card: 720p + Persian audio + English subtitles, renamed', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { popup } = await popupFor(t, 'd4');
  const card = popup.getByTestId('media-card');
  await card.getByTestId('expand').click();
  await card.getByText('720p', { exact: true }).last().click();
  await card.getByText('Persian', { exact: true }).first().click();
  await card.getByText('English', { exact: true }).last().click();
  // Plan 040: what the file is, in words, beside its choices; the best quality on the card.
  await expect(card.getByTestId('summary')).toContainText('1920×1080');
  await expect(card.getByTestId('facts')).toContainText('HLS stream');
  await expect(card.getByTestId('facts')).toContainText('English, Persian');
  await card.getByLabel('File name').fill('My keynote');
  await shoot(popup, 'popup-d4-expanded');
  await card
    .getByRole('button', { name: /Download 720p/ })
    .last()
    .click();
  await expect(card.getByTestId('job-strip')).toContainText('Saved', { timeout: 60_000 });
  const job = await newest(t);
  const done = await finished(t.context, t.extensionId, job.id);
  expect(done.filename).toBe('My keynote.mp4');
  const info = await probe(done.path ?? '');
  expect(info.streams.find((s) => s.type === 'video')?.height).toBe(720);
  expect(info.streams.find((s) => s.type === 'audio')?.lang).toBe('fas');
  expect(done.extras?.[0]?.filename).toBe('My keynote.en.vtt');
});

test('empty page shows the hint; DRM shows the lock', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { popup: drm } = await popupFor(t, 'd12');
  await expect(drm.getByTestId('media-card')).toContainText('Protected (DRM)');
  await shoot(drm, 'popup-d12-drm');
  const { popup: empty } = await popupFor(t, 'd17');
  // d17's canvas is detected after ~2 s of drawing; before that the page is empty.
  await expect(
    empty.getByText('Nothing found on this page yet').or(empty.getByTestId('media-card')),
  ).toBeVisible();
});

test('download from a link: found in a background tab, saved, the tab closes itself', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { popup } = await popupFor(t, 'd1');
  await popup.getByLabel('Download from a link').fill(t.fixtures.page('d4'));
  await popup.getByTestId('open-link').click();
  await expect(popup.getByTestId('link-banner')).toContainText('opened in the background');
  const card = popup.getByTestId('media-card');
  await expect(card).toHaveCount(1, { timeout: 20_000 });
  const known = new Set(
    (await call<Job[]>(t.context, t.extensionId, 'downloads.list')).map((j) => j.id),
  );
  await card.getByTestId('quality').first().click();
  let job: Job | undefined;
  await expect
    .poll(async () => {
      job = (await call<Job[]>(t.context, t.extensionId, 'downloads.list')).find(
        (j) => !known.has(j.id),
      );
      return !!job;
    })
    .toBe(true);
  const done = await finished(t.context, t.extensionId, (job as Job).id, 60_000);
  expect(done.state).toBe('done');
  await expect(card.getByTestId('job-strip')).toContainText('Saved');
  // The link tab had nothing left to do: it closed by itself.
  const linkTab = done.tabId;
  await expect
    .poll(
      () =>
        serviceWorker.evaluate(
          async (id) => (await chrome.tabs.query({})).some((x) => x.id === id),
          linkTab,
        ),
      { timeout: 10_000 },
    )
    .toBe(false);
  await shoot(popup, 'popup-link-saved');
});

// Plan 027: tab capture needs a click on the toolbar icon (activeTab), which headless tests
// can't make; here the popup must say so plainly instead of failing silently.
test('Record this tab without the toolbar click explains what to do', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const { popup } = await popupFor({ context, extensionId, serviceWorker, fixtures }, 'd1');
  await popup.getByTestId('record-tab').click();
  const alert = popup.getByRole('alert');
  const jobs = async () =>
    (await call<Job[]>(context, extensionId, 'downloads.list')).filter((j) => j.tabCapture);
  await expect.poll(async () => (await alert.count()) > 0 || (await jobs()).length > 0).toBe(true);
  if ((await jobs()).length) {
    const job = (await jobs())[0] as Job;
    await new Promise((r) => setTimeout(r, 3000));
    await call(context, extensionId, 'downloads.stop', { jobId: job.id });
    console.log(
      `tab capture ran headless: ${JSON.stringify(await finished(context, extensionId, job.id, 60_000))}`,
    );
  } else {
    console.log(`tab capture refused headless: ${await alert.textContent()}`);
    await expect(alert).toContainText('toolbar icon');
  }
});

// Plan 052 (owner, msg 018): closing the popup and opening it again must not lose what was
// being chosen. A popup is destroyed when it closes; here it is closed and opened as a page.
test('the popup comes back as it was left: open card, choices, folder — per page', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { page, popup, tabId } = await popupFor(t, 'd4');
  let card = popup.getByTestId('media-card');
  await card.getByTestId('expand').click();
  await card.getByText('Audio only', { exact: true }).click();
  await card.getByText('MP3', { exact: true }).click();
  await card.getByText('Persian', { exact: true }).first().click();
  await card.getByLabel('Save in folder (inside Downloads)').fill('Talks');
  await popup.waitForTimeout(300);
  await popup.close();

  const again = await context.newPage();
  await again.setViewportSize({ width: 420, height: 600 });
  await again.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
  card = again.getByTestId('media-card');
  await expect(card.getByTestId('expand')).toHaveAttribute('aria-expanded', 'true');
  await expect(card.getByRole('radio', { name: 'Audio only' })).toBeChecked();
  await expect(card.getByRole('radio', { name: 'MP3' })).toBeChecked();
  await expect(card.getByRole('radio', { name: /^Persian/ })).toBeChecked();
  await expect(card.getByLabel('Save in folder (inside Downloads)')).toHaveValue('Talks');
  await shoot(again, 'popup-d4-reopened');
  await again.close();

  // Another page in the same tab starts fresh.
  await page.goto(fixtures.page('d1'));
  await fixtureState(page);
  const fresh = await context.newPage();
  await fresh.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
  await expect(fresh.getByTestId('media-card').first()).toBeVisible();
  await expect(fresh.getByTestId('expand').first()).toHaveAttribute('aria-expanded', 'false');
});

// Plan 055 (owner, msg 021): Settings → Appearance → Popup look reaches the popup.
test('the popup wears the look chosen in Settings', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  try {
    for (const look of ['refined', 'media', 'compact'] as const) {
      await call(context, extensionId, 'settings.update', { appearance: { popupLook: look } });
      const { popup, page } = await popupFor(t, 'd1');
      await expect(popup.locator('.vg-popup')).toHaveAttribute('data-look', look);
      await expect(popup.getByTestId('media-card').first()).toBeVisible();
      await shoot(popup, `popup-look-${look}`);
      await popup.close();
      await page.close();
    }
  } finally {
    await call(context, extensionId, 'settings.update', { appearance: { popupLook: 'refined' } });
  }
});

// Plan 061: the "Include in batch" boxes and the "N selected · Save N" bar.
test('two cards included, Save 2 saves both at their best quality', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const { popup } = await popupFor({ context, extensionId, serviceWorker, fixtures }, 'd1');
  // The box a person sees (the input itself is screen-reader only).
  const boxes = popup.getByTestId('media-card').locator('[data-part="batch"] label');
  await expect(boxes.nth(1)).toBeVisible({ timeout: 15_000 });
  await boxes.nth(0).click();
  await boxes.nth(1).click();
  await expect(popup.getByTestId('media-card').getByLabel('Include in batch').nth(1)).toBeChecked();
  await expect(popup.getByText('2 selected · best quality')).toBeVisible();
  await shoot(popup, 'popup-batch-bar');
  const before = await call<Job[]>(context, extensionId, 'downloads.list');
  await popup.getByRole('button', { name: 'Save 2' }).click();
  let fresh: Job[] = [];
  await expect
    .poll(async () => {
      const jobs = await call<Job[]>(context, extensionId, 'downloads.list');
      fresh = jobs.filter((j) => !before.some((b) => b.id === j.id));
      return fresh.length;
    })
    .toBe(2);
  for (const job of fresh) {
    const done = await finished(context, extensionId, job.id);
    expect(done.state, done.error).toBe('done');
  }
});

// Plan 126: closing the tab used to make a running download look like it never existed — the
// popup built its cards only from the tab in front. A job with no card gets its own row.
test('a download whose tab is closed still shows in the popup', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  // Slow enough that it is still going while the popup is opened: only jobs still going get
  // a row, and this fixture finishes in a blink at full speed.
  await call(context, extensionId, 'settings.update', { download: { speedLimitKb: 64 } });
  try {
    const source = await detected(
      context,
      serviceWorker,
      extensionId,
      fixtures.page('d1'),
      'd1/video.mp4',
    );
    const job = await call<Job>(context, extensionId, 'downloads.start', {
      tabId: source.tabId,
      mediaId: source.media.id,
      method: 'parallel',
    });
    await source.page.close();
    // A different page, whose own videos have nothing to do with that job.
    const elsewhere = await popupFor({ context, extensionId, serviceWorker, fixtures }, 'd2');
    const row = elsewhere.popup.locator(`[data-testid="elsewhere-job"][data-job-id="${job.id}"]`);
    await expect(row).toHaveCount(1, { timeout: 15_000 });
    await expect(row).toContainText(job.title ?? job.filename);
    await expect(elsewhere.popup.getByTestId('elsewhere')).toContainText(
      'Downloads from other tabs',
    );
    await shoot(elsewhere.popup, 'popup-elsewhere-job');
    // Its controls work from here.
    await row.getByRole('button', { name: 'Cancel' }).click();
    await expect
      .poll(
        async () =>
          (await call<Job[]>(context, extensionId, 'downloads.list')).find((j) => j.id === job.id)
            ?.state,
        { timeout: 20_000 },
      )
      .toBe('canceled');
    await elsewhere.popup.close();
    await elsewhere.page.close();
  } finally {
    await call(context, extensionId, 'settings.update', { download: { speedLimitKb: 0 } });
  }
});

// Plan 125: every video card carries a Play button, and a capture or a DRM card does not.
test('video cards offer Play, non-video cards do not', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const { popup, page } = await popupFor({ context, extensionId, serviceWorker, fixtures }, 'd1');
  const videoCard = popup.locator('[data-testid="media-card"][data-action="download"]').first();
  await expect(videoCard).toBeVisible({ timeout: 15_000 });
  await expect(videoCard.getByTestId('play')).toBeVisible();
  await expect(videoCard.getByTestId('play')).toHaveAttribute(
    'aria-label',
    "Play in the extension's player",
  );
  // An image card is a download, not something to watch.
  const imageCard = popup.locator('[data-testid="media-card"]').filter({ hasText: 'thumb.jpg' });
  if (await imageCard.count()) await expect(imageCard.first().getByTestId('play')).toHaveCount(0);
  await popup.close();
  await page.close();
});
