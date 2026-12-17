/// <reference types="chrome" />
// Plan 008: HLS and DASH downloads — segments fetched by the offscreen engine, remuxed, saved,
// and probed against the source (learnings/004). Selection, sidecars, protections, controls.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Job, Media } from '@downloader-extension/core';
import {
  decodedHash,
  type Expect,
  FIXTURES,
  MEDIA_DIR,
  type Protection,
  probe,
} from '@downloader-extension/fixtures';
import type { BrowserContext, Worker } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import {
  call,
  detected,
  expectProbes,
  finished,
  spoolEntries,
  watchSuggestedNames,
} from './helpers.ts';

interface T {
  context: BrowserContext;
  extensionId: string;
  serviceWorker: Worker;
  fixtures: { page: (id: string, p?: Protection[]) => string };
}

async function start(
  t: T,
  pageId: string,
  path: string,
  protect: Protection[] = [],
  pick: (m: Media) => Record<string, unknown> = () => ({}),
): Promise<{ job: Job; media: Media }> {
  const { tabId, media } = await detected(
    t.context,
    t.serviceWorker,
    t.extensionId,
    t.fixtures.page(pageId, protect),
    path,
  );
  // Manifests are parsed asynchronously after detection: wait for the renditions/duration.
  let ready = media;
  await expect
    .poll(async () => {
      const list = await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', { tabId });
      ready = list.find((m) => m.id === media.id) ?? media;
      return ready.duration !== undefined;
    })
    .toBe(true);
  const job = await call<Job>(t.context, t.extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
    ...pick(ready),
  });
  return { job, media: ready };
}

const jobOf = async (t: T, id: string) =>
  (await call<Job[]>(t.context, t.extensionId, 'downloads.list')).find((j) => j.id === id);

const SEGMENTED = FIXTURES.filter(
  (f) =>
    (f.plan === 8 ||
      f.plan === 23 ||
      f.id.startsWith('d11-') ||
      f.id === 'd4' ||
      f.id === 'd13' ||
      f.id === 'd3-api') &&
    !f.gap &&
    f.media[0]?.expect.kind === 'file',
);

test.describe('every segmented fixture downloads and probes as its source', () => {
  for (const f of SEGMENTED) {
    const item = f.media[0];
    if (!item) continue;
    test(`${f.id} (${f.title})`, async ({ context, extensionId, serviceWorker, fixtures }) => {
      const t = { context, extensionId, serviceWorker, fixtures };
      const { job } = await start(t, f.id, item.path);
      expect(job.kind).toMatch(/^(hls|dash|smooth)$/);
      expect(job.method).toBe('parallel');
      const done = await finished(t.context, t.extensionId, job.id, 60_000);
      expect(done.filename).toMatch(/\.mp4$/);
      expect(done.segments?.phase).toBe('muxing');
      await expectProbes(done, item.expect);
      // Its scratch files (pieces + spooled output) are gone once Chrome has the file.
      await expect.poll(() => spoolEntries(t.context, t.extensionId)).not.toContain(job.id);
    });
  }
});

test('SAMPLE-AES (identity key) decrypts to exactly the source picture and sound', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { job } = await start(t, 'd6-sample-aes', 'd6/sample-aes.m3u8');
  const done = await finished(t.context, t.extensionId, job.id, 60_000);
  expect(done.state, done.error).toBe('done');
  // Video: the same frames as the clear source. Audio: decodes cleanly (TS carries no priming
  // edit list, so its sample count differs from the MP4 source; exactness is unit-tested).
  const video = await decodedHash(done.path ?? '', 'v');
  expect(video.errors).toEqual([]);
  expect(video.hash).toBe((await decodedHash(join(MEDIA_DIR, 'src/av720.mp4'), 'v')).hash);
  expect((await decodedHash(done.path ?? '', 'a')).errors).toEqual([]);
});

test('HLS: chosen rendition, chosen audio language, subtitle sidecar', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  // The saved name is Chrome's to give: Playwright renames every file to a GUID (learnings/005),
  // so ask Chrome what it was about to call the file instead of reading the disk.
  const watcher = await watchSuggestedNames(context);
  const { job } = await start(t, 'd4', 'd4/master.m3u8', [], (m) => ({
    renditionId: m.renditions.find((r) => r.height === 720)?.id,
    audioTrackId: m.tracks.find((x) => x.type === 'audio' && x.lang === 'fa')?.id,
    subtitleTrackIds: m.tracks
      .filter((x) => x.type === 'subtitle' && x.lang === 'en')
      .map((x) => x.id),
  }));
  expect(job.filename).toContain('[720p] [Persian]');
  const done = await finished(t.context, t.extensionId, job.id, 60_000);
  const expected: Expect = {
    kind: 'file',
    duration: 20,
    streams: [
      { type: 'video', codec: 'h264', width: 1280, height: 720 },
      { type: 'audio', codec: 'aac', lang: 'fas' },
    ],
  };
  await expectProbes(done, expected);
  // Chromium 579563: a blob URL's `filename` argument is ignored, so the blob's own document
  // names it through an anchor's `download` attribute. Chrome must be about to call the file
  // exactly what the card said.
  const named = watcher.names.find((n) => n.url.startsWith('blob:'));
  await watcher.close();
  expect(named?.filename).toBe(job.filename);
  const sidecar = done.extras?.[0];
  expect(sidecar?.filename).toMatch(/\.en\.vtt$/);
  let path = '';
  await expect
    .poll(async () => {
      path = await t.serviceWorker.evaluate(async (id) => {
        const [item] = await chrome.downloads.search({ id });
        return item?.state === 'complete' ? item.filename : '';
      }, sidecar?.downloadId ?? -1);
      return path;
    })
    .not.toBe('');
  expect(existsSync(path)).toBe(true);
  expect(readFileSync(path, 'utf8')).toMatch(/^WEBVTT[\s\S]*-->/);
});

test('Smooth: a chosen quality level', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { job } = await start(t, 'd13', 'd13/stream.ism/Manifest', [], (m) => ({
    renditionId: m.renditions.find((r) => r.height === 360)?.id,
  }));
  const done = await finished(t.context, t.extensionId, job.id, 60_000);
  expect(done.state, done.error).toBe('done');
  const video = await decodedHash(done.path ?? '', 'v');
  expect(video.errors).toEqual([]);
  expect(video.hash).toBe((await decodedHash(join(MEDIA_DIR, 'src/v360p.mp4'), 'v')).hash);
});

test('DASH: chosen Representation and audio language', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { job } = await start(t, 'd11-time', 'd11/time/manifest.mpd', [], (m) => ({
    renditionId: m.renditions.find((r) => r.height === 360)?.id,
    audioTrackId: m.tracks.find((x) => x.type === 'audio' && x.lang === 'fa')?.id,
  }));
  const done = await finished(t.context, t.extensionId, job.id, 60_000);
  expect(done.state, done.error).toBe('done');
  const info = await probe(done.path ?? '');
  expect(info.streams.find((s) => s.type === 'video')?.height).toBe(360);
  expect(info.streams.find((s) => s.type === 'audio')?.lang).toBe('fas');
});

test('audio only: HLS becomes an .m4a with no video', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { job } = await start(t, 'd4', 'd4/master.m3u8', [], () => ({ audioOnly: true }));
  const done = await finished(t.context, t.extensionId, job.id, 60_000);
  expect(done.state, done.error).toBe('done');
  expect(done.filename).toMatch(/\.m4a$/);
  expect(done.filename).not.toContain('p]');
  const info = await probe(done.path ?? '');
  expect(info.streams.map((s) => s.type)).toEqual(['audio']);
  expect(Math.abs(info.duration - 20)).toBeLessThan(0.5);
});

for (const protect of [
  ['referer'],
  ['cookie'],
  ['signed'],
  ['origin', 'referer'],
] as Protection[][]) {
  test(`AES-128 HLS protected by ${protect.join('+')}: segments and key fetched with the page's credentials`, async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    if (protect.includes('cookie')) {
      const login = await t.context.newPage();
      await login.goto(`${t.fixtures.page('d5').split('/p/')[0]}/login`);
      await login.click('#login');
    }
    const item = FIXTURES.find((f) => f.id === 'd5')?.media[0];
    const { job } = await start(t, 'd5', 'd5/index.m3u8', protect);
    await expectProbes(
      await finished(t.context, t.extensionId, job.id, 60_000),
      item?.expect as Expect,
    );
  });
}

test('rate-limited segments back off and complete', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const item = FIXTURES.find((f) => f.id === 'd3-ts')?.media[0];
  const { job } = await start(t, 'd3-ts', 'd3-ts/index.m3u8', ['ratelimit']);
  await expectProbes(
    await finished(t.context, t.extensionId, job.id, 90_000),
    item?.expect as Expect,
  );
});

test('pause keeps fetched segments; resume finishes without refetching them', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { job } = await start(t, 'd4', 'd4/master.m3u8', ['slow']);
  await expect.poll(async () => (await jobOf(t, job.id))?.segments?.done ?? 0).toBeGreaterThan(2);
  const paused = await call<Job>(t.context, t.extensionId, 'downloads.pause', { jobId: job.id });
  expect(paused.state).toBe('paused');
  const at = paused.segments?.done ?? 0;
  await new Promise((r) => setTimeout(r, 1500));
  expect((await jobOf(t, job.id))?.state).toBe('paused');
  await call<Job>(t.context, t.extensionId, 'downloads.resume', { jobId: job.id });
  // The first progress report after resuming starts from the kept pieces, not zero.
  await expect.poll(async () => (await jobOf(t, job.id))?.state).toMatch(/running|done/);
  const resumed = await jobOf(t, job.id);
  expect(resumed?.segments?.done ?? 0).toBeGreaterThanOrEqual(at);
  const best = FIXTURES.find((f) => f.id === 'd4')?.media[0]?.expect as Expect;
  await expectProbes(await finished(t.context, t.extensionId, job.id, 90_000), best);
});

test('cancel stops a segmented job; retry downloads it again', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { job } = await start(t, 'd4', 'd4/master.m3u8', ['slow']);
  await expect.poll(async () => (await jobOf(t, job.id))?.segments?.done ?? 0).toBeGreaterThan(0);
  const canceled = await call<Job>(t.context, t.extensionId, 'downloads.cancel', { jobId: job.id });
  expect(canceled.state).toBe('canceled');
  await new Promise((r) => setTimeout(r, 1000));
  expect((await jobOf(t, job.id))?.state).toBe('canceled');
  await expect.poll(() => spoolEntries(t.context, t.extensionId)).not.toContain(job.id);
  await call<Job>(t.context, t.extensionId, 'downloads.retry', { jobId: job.id });
  const best = FIXTURES.find((f) => f.id === 'd4')?.media[0]?.expect as Expect;
  await expectProbes(await finished(t.context, t.extensionId, job.id, 90_000), best);
});

test('a service-worker restart mid-download does not lose a segmented job', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { job } = await start(t, 'd4', 'd4/master.m3u8', ['slow']);
  await expect.poll(async () => (await jobOf(t, job.id))?.segments?.done ?? 0).toBeGreaterThan(0);
  const page = t.context.pages()[0] ?? (await t.context.newPage());
  const cdp = await t.context.newCDPSession(page);
  const { targetInfos } = await cdp.send('Target.getTargets');
  const sw = targetInfos.find((x) => x.type === 'service_worker' && x.url.includes(t.extensionId));
  await cdp.send('Target.closeTarget', { targetId: sw?.targetId ?? '' });
  const best = FIXTURES.find((f) => f.id === 'd4')?.media[0]?.expect as Expect;
  await expectProbes(await finished(t.context, t.extensionId, job.id, 90_000), best);
});

async function liveMedia(t: T, query = ''): Promise<{ tabId: number; media: Media }> {
  const { tabId, media } = await detected(
    t.context,
    t.serviceWorker,
    t.extensionId,
    t.fixtures.page('d9') + query,
    'd9/live.m3u8',
  );
  await expect
    .poll(async () => {
      const list = await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', { tabId });
      return list.find((m) => m.id === media.id)?.live;
    })
    .toBe(true);
  return { tabId, media };
}

test('live HLS: recording from now, stopped after 30 s, is 30 s long', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.setTimeout(120_000);
  const t = { context, extensionId, serviceWorker, fixtures };
  const { tabId, media } = await liveMedia(t);
  const job = await call<Job>(t.context, t.extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
  });
  expect(job.method).toBe('record');
  expect(job.liveFrom).toBe('now');
  await new Promise((r) => setTimeout(r, 30_000));
  const live = await jobOf(t, job.id);
  expect(live?.state).toBe('running');
  expect(live?.segments?.done ?? 0).toBeGreaterThan(10);
  await call<Job>(t.context, t.extensionId, 'downloads.stop', { jobId: job.id });
  const done = await finished(t.context, t.extensionId, job.id, 60_000);
  expect(done.state, done.error).toBe('done');
  const info = await probe(done.path ?? '');
  expect(info.streams.map((s) => s.type).sort()).toEqual(['audio', 'video']);
  // The newest segment at the start (≤2 s old) + 30 s of new ones, segment-granular.
  expect(info.duration).toBeGreaterThan(28);
  expect(info.duration).toBeLessThan(35);
});

test('live HLS: a stream that ends stops the recording by itself', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.setTimeout(90_000);
  const t = { context, extensionId, serviceWorker, fixtures };
  const { tabId, media } = await liveMedia(t, `?endAt=${Date.now() + 14_000}`);
  const job = await call<Job>(t.context, t.extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
    from: 'start',
  });
  const done = await finished(t.context, t.extensionId, job.id, 60_000);
  expect(done.state, done.error).toBe('done');
  const info = await probe(done.path ?? '');
  // Window start (5 segments back) to the end: at least 10 s.
  expect(info.duration).toBeGreaterThan(9);
});
