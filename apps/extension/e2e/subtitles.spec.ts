/// <reference types="chrome" />
// Plan 060 (owner msg 024: "Subtitles as files"): the checked subtitles saved on their own,
// as the site sends them or converted to SRT; from the popup and through downloads.start.
import { readFileSync } from 'node:fs';
import type { Job, Media } from '@downloader-extension/core';
import { expect, fixtureState, shoot, test } from './fixtures.ts';
import { call, finished, tabIdOf } from './helpers.ts';

async function d4(t: {
  context: import('@playwright/test').BrowserContext;
  serviceWorker: import('@playwright/test').Worker;
  extensionId: string;
  fixtures: { page: (id: string) => string };
}) {
  const page = await t.context.newPage();
  await page.goto(t.fixtures.page('d4'));
  await fixtureState(page);
  const tabId = await tabIdOf(t.serviceWorker, page);
  let media: Media | undefined;
  await expect
    .poll(
      async () => {
        const list = await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', {
          tabId,
        });
        media = list.find((m) => m.tracks.some((x) => x.type === 'subtitle'));
        return !!media;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return { page, tabId, media: media as Media };
}

test('downloads.start subtitlesOnly: each checked track a file, converted to SRT', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const { tabId, media } = await d4({ context, serviceWorker, extensionId, fixtures });
  const subs = media.tracks.filter((x) => x.type === 'subtitle');
  expect(subs.length).toBe(2);
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
    subtitleTrackIds: subs.map((x) => x.id),
    subtitlesOnly: true,
    subtitleFormat: 'srt',
    filename: 'Keynote.srt',
  });
  const done = await finished(context, extensionId, job.id);
  expect(done.state, done.error).toBe('done');
  expect(done.filename).toMatch(/^Keynote\.(en|fa)\.srt$/);
  const main = readFileSync(done.path ?? '', 'utf8');
  expect(main).toMatch(/^1\n00:00:00,000 --> 00:00:03,000\n\[(en|fa)\] cue 1/);
  expect(main).not.toContain('WEBVTT');
  expect(done.extras?.map((x) => x.filename)).toEqual([
    expect.stringMatching(/^Keynote\.(en|fa)\.srt$/),
  ]);
  expect(done.extras?.[0]?.filename).not.toBe(done.filename);
});

test('popup: "Subtitles only" saves the checked one as sent, without the video', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const { tabId } = await d4({ context, serviceWorker, extensionId, fixtures });
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 420, height: 600 });
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
  const card = popup.getByTestId('media-card');
  await card.getByTestId('expand').click();
  const only = card.getByTestId('subtitles-only');
  await expect(only).toBeDisabled();
  await card.getByText('English', { exact: true }).last().click();
  await expect(only).toBeEnabled();
  await shoot(popup, 'subtitles-only');
  const before = await call<Job[]>(context, extensionId, 'downloads.list');
  await only.click();
  let job: Job | undefined;
  await expect
    .poll(async () => {
      const jobs = await call<Job[]>(context, extensionId, 'downloads.list');
      job = jobs.find((j) => !before.some((b) => b.id === j.id));
      return !!job;
    })
    .toBe(true);
  const done = await finished(context, extensionId, (job as Job).id);
  expect(done.state, done.error).toBe('done');
  expect(done.filename).toMatch(/\.en\.vtt$/);
  expect(done.filename).not.toMatch(/\[\d+p\]/);
  expect(readFileSync(done.path ?? '', 'utf8')).toMatch(/^WEBVTT/);
});

test('<track> subtitle files are listed on their own and save as the file', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('x-tracks'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  let subs: Media[] = [];
  await expect
    .poll(
      async () => {
        const list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        subs = list.filter((m) => m.content === 'subtitle');
        return subs.map((m) => m.title).sort();
      },
      { timeout: 10_000 },
    )
    .toEqual(['Subtitles · English (en)', 'Subtitles · Persian (fa)']);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 420, height: 600 });
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
  const card = popup.getByTestId('media-card').filter({ hasText: 'Subtitles · English' });
  await expect(card).toContainText('VTT');
  await shoot(popup, 'subtitles-tracks');
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: (subs.find((m) => m.title?.includes('English')) as Media).id,
  });
  const done = await finished(context, extensionId, job.id);
  expect(done.state, done.error).toBe('done');
  expect(done.filename).toBe('Subtitles · English (en).vtt');
  expect(readFileSync(done.path ?? '', 'utf8')).toContain('[en] cue 1');
});
