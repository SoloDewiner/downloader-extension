/// <reference types="chrome" />
// Plan 059 (owner msg 024: «گاهی اوقات عکس‌ها»): images. Off by default on unknown sites;
// with "Find large images on any page" on, large pictures are listed at their biggest size
// (srcset), GIFs and the share image too, icons never; an image downloads as itself.
import { existsSync } from 'node:fs';
import type { Job, Media } from '@downloader-extension/core';
import { probe } from '@downloader-extension/fixtures';
import { expect, fixtureState, shoot, test } from './fixtures.ts';
import { call, finished, tabIdOf } from './helpers.ts';

const listOf = (
  context: import('@playwright/test').BrowserContext,
  extensionId: string,
  tabId: number,
) => call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });

test('images: none listed with page images off; on (the default since plan 110), large ones at their biggest size', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  try {
    await call(context, extensionId, 'settings.update', { detection: { pageImages: false } });
    const page = await context.newPage();
    await page.goto(fixtures.page('x-images'));
    await fixtureState(page);
    const tabId = await tabIdOf(serviceWorker, page);
    await page.waitForTimeout(800);
    expect(
      (await listOf(context, extensionId, tabId)).filter((m) => m.content === 'image'),
    ).toEqual([]);

    await call(context, extensionId, 'settings.update', { detection: { pageImages: true } });
    let images: Media[] = [];
    await expect
      .poll(
        async () => {
          images = (await listOf(context, extensionId, tabId)).filter((m) => m.content === 'image');
          return images.map((m) => (m.sources[0]?.url ?? '').replace(/^.*\/img\//, '')).sort();
        },
        { timeout: 10_000 },
      )
      .toEqual(['anim.gif', 'photo-1600.jpg', 'share.jpg']);
    const photo = images.find((m) => m.sources[0]?.url.endsWith('photo-1600.jpg')) as Media;
    expect(photo.renditions[0]).toMatchObject({ width: 1600, height: 1000 });
    expect(photo.title).toBe('A test photo');

    // In the popup: an Image chip, image cards with type and size, a download as the file.
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 420, height: 600 });
    await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
    const card = popup.getByTestId('media-card').filter({ hasText: 'A test photo' });
    await expect(card).toBeVisible();
    await expect(popup.getByTestId('where')).toContainText('3 images');
    await expect(card).toContainText('JPG');
    await expect(card.getByTestId('summary')).toHaveText('1600×1000 · JPG');
    await shoot(popup, 'images-popup');
    await card
      .getByRole('button', { name: /^Download/ })
      .first()
      .click();
    let job: Job | undefined;
    await expect
      .poll(async () => {
        const jobs = await call<Job[]>(context, extensionId, 'downloads.list');
        job = jobs.find((j) => j.mediaId === photo.id);
        return !!job;
      })
      .toBe(true);
    const done = await finished(context, extensionId, (job as Job).id);
    expect(done.state, done.error).toBe('done');
    expect(done.filename).toMatch(/^A test photo\.jpg$/);
    expect(existsSync(done.path ?? '')).toBe(true);
    const p = await probe(done.path ?? '');
    expect(p.streams[0]).toMatchObject({ width: 1600, height: 1000 });
  } finally {
    await call(context, extensionId, 'settings.reset');
  }
});
