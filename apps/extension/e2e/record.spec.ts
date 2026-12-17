/// <reference types="chrome" />
// Plan 010/073: MSE players captured in place (no reload) — the player is walked through its
// timeline, the hook copies every append to the
// hidden recorder frame, and the file is assembled when the stream ends or on stop.

import type { Job, Media } from '@downloader-extension/core';
import { type Expect, FIXTURES, mismatches, probe } from '@downloader-extension/fixtures';
import type { BrowserContext, Worker } from '@playwright/test';
import { expect, fixtureState, test } from './fixtures.ts';
import { call, finished, spoolEntries, tabIdOf } from './helpers.ts';

interface T {
  context: BrowserContext;
  extensionId: string;
  serviceWorker: Worker;
  fixtures: { page: (id: string) => string };
}

async function mseMedia(t: T, pageId: string): Promise<{ tabId: number; media: Media }> {
  const page = await t.context.newPage();
  await page.goto(t.fixtures.page(pageId));
  await fixtureState(page);
  const tabId = await tabIdOf(t.serviceWorker, page);
  let media: Media | undefined;
  await expect
    .poll(async () => {
      const list = await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', { tabId });
      media = list.find((m) => m.kind === 'mse');
      return !!media;
    })
    .toBe(true);
  return { tabId, media: media as Media };
}

for (const id of ['d15-fetch', 'd15-ws', 'd15-switch']) {
  test(`${id}: recording from the start saves the whole stream`, async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    const { tabId, media } = await mseMedia(t, id);
    const job = await call<Job>(t.context, t.extensionId, 'downloads.record', {
      tabId,
      mediaId: media.id,
      speed: 4,
    });
    expect(job.method).toBe('record');
    // The fixture player ends its stream (endOfStream) after the last fragment: auto-stop.
    const done = await finished(t.context, t.extensionId, job.id, 60_000);
    expect(done.state, done.error).toBe('done');
    const expected = FIXTURES.find((f) => f.id === id)?.media[0]?.expect as Expect;
    expect(mismatches(await probe(done.path ?? ''), expected)).toEqual([]);
    await expect.poll(() => spoolEntries(t.context, t.extensionId)).not.toContain(job.id);
  });
}

test('stop saves what was captured so far', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { tabId, media } = await mseMedia(t, 'd15-fetch');
  const job = await call<Job>(t.context, t.extensionId, 'downloads.record', {
    tabId,
    mediaId: media.id,
    fromStart: false,
  });
  // Plan 073: captured in place — the walk makes the player append; no reload.
  await expect
    .poll(
      async () =>
        (await call<Job[]>(t.context, t.extensionId, 'downloads.list')).find((j) => j.id === job.id)
          ?.bytes.done ?? 0,
    )
    // Past the start-up segment: some picture and sound are in.
    .toBeGreaterThan(200_000);
  await call<Job>(t.context, t.extensionId, 'downloads.stop', { jobId: job.id });
  const done = await finished(t.context, t.extensionId, job.id, 60_000);
  expect(done.state, done.error).toBe('done');
  const info = await probe(done.path ?? '');
  expect(info.streams.map((s) => s.type).sort()).toEqual(['audio', 'video']);
});

test('cancel throws the recording away', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { tabId, media } = await mseMedia(t, 'd15-ws');
  const job = await call<Job>(t.context, t.extensionId, 'downloads.record', {
    tabId,
    mediaId: media.id,
    fromStart: false,
  });
  const canceled = await call<Job>(t.context, t.extensionId, 'downloads.cancel', { jobId: job.id });
  expect(canceled.state).toBe('canceled');
  await expect.poll(() => spoolEntries(t.context, t.extensionId)).not.toContain(job.id);
});

test("recording refuses what isn't an MSE player", async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const page = await t.context.newPage();
  await page.goto(t.fixtures.page('d1'));
  await fixtureState(page);
  const tabId = await tabIdOf(t.serviceWorker, page);
  let media: Media | undefined;
  await expect
    .poll(async () => {
      media = (await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', { tabId }))[0];
      return !!media;
    })
    .toBe(true);
  const res = await call<Job>(t.context, t.extensionId, 'downloads.record', {
    tabId,
    mediaId: media?.id,
  }).catch((e: Error) => e);
  expect(String(res)).toContain('recording is for MSE players');
});

test('a recording survives being assembled by a fresh offscreen document', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { tabId, media } = await mseMedia(t, 'd15-fetch');
  // No offscreen document while the recorder frame spools: the one created for assembly
  // sweeps leftovers at startup and must keep this job's files.
  const page = t.context.pages()[0] ?? (await t.context.newPage());
  const cdp = await t.context.newCDPSession(page);
  const { targetInfos } = await cdp.send('Target.getTargets');
  for (const x of targetInfos.filter((i) => i.url.includes(`${extensionId}/offscreen.html`)))
    await cdp.send('Target.closeTarget', { targetId: x.targetId }).catch(() => {});
  await cdp.detach();
  const job = await call<Job>(t.context, t.extensionId, 'downloads.record', {
    tabId,
    mediaId: media.id,
  });
  const done = await finished(t.context, t.extensionId, job.id, 60_000);
  expect(done.state, done.error).toBe('done');
  const expected = FIXTURES.find((f) => f.id === 'd15-fetch')?.media[0]?.expect as Expect;
  expect(mismatches(await probe(done.path ?? ''), expected)).toEqual([]);
});

// --- plan 011: real-time capture ---
async function mediaOf(t: T, pageId: string, kind: Media['kind'] | ((m: Media) => boolean)) {
  const page = await t.context.newPage();
  await page.goto(t.fixtures.page(pageId));
  await fixtureState(page);
  const tabId = await tabIdOf(t.serviceWorker, page);
  const match = typeof kind === 'function' ? kind : (m: Media) => m.kind === kind;
  let media: Media | undefined;
  await expect
    .poll(async () => {
      media = (
        await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', { tabId })
      ).find(match);
      return !!media;
    })
    .toBe(true);
  return { tabId, media: media as Media };
}

for (const [pageId, kind] of [
  ['d17', 'canvas'],
  ['d18', 'webrtc'],
] as const) {
  test(`${pageId}: a ${kind} capture stopped after 4 s has picture and sound`, async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    const { tabId, media } = await mediaOf(t, pageId, kind);
    const job = await call<Job>(t.context, t.extensionId, 'downloads.capture', {
      tabId,
      mediaId: media.id,
    });
    expect(job.method).toBe('record');
    await new Promise((r) => setTimeout(r, 4000));
    await call<Job>(t.context, t.extensionId, 'downloads.stop', { jobId: job.id });
    const done = await finished(t.context, t.extensionId, job.id, 60_000);
    expect(done.state, done.error).toBe('done');
    const info = await probe(done.path ?? '');
    expect(info.streams.map((s) => s.type).sort()).toEqual(['audio', 'video']);
    expect(info.duration).toBeGreaterThan(3);
    await expect.poll(() => spoolEntries(t.context, t.extensionId)).not.toContain(job.id);
  });
}

test('element capture plays the video and stops when it ends', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.setTimeout(90_000);
  const t = { context, extensionId, serviceWorker, fixtures };
  const { tabId, media } = await mediaOf(
    t,
    'd1',
    (m) => !!m.sources[0]?.url.endsWith('/d1/video.mp4'),
  );
  const job = await call<Job>(t.context, t.extensionId, 'downloads.capture', {
    tabId,
    mediaId: media.id,
  });
  const done = await finished(t.context, t.extensionId, job.id, 60_000);
  expect(done.state, done.error).toBe('done');
  const info = await probe(done.path ?? '');
  expect(info.streams.map((s) => s.type).sort()).toEqual(['audio', 'video']);
  expect(info.duration).toBeGreaterThan(18);
  expect(info.duration).toBeLessThan(22);
});
