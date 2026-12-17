/// <reference types="chrome" />
// Plan 007: direct-file downloads through both methods, protections, controls, restarts.

import type { Job, Media } from '@downloader-extension/core';
import { FIXTURES, type Protection } from '@downloader-extension/fixtures';
import type { BrowserContext, Worker } from '@playwright/test';
import { capability, expect, fixtureState, test } from './fixtures.ts';
import { call, detected, expectProbes, finished, spoolEntries, tabIdOf } from './helpers.ts';

const d1 = FIXTURES.find((f) => f.id === 'd1');
const d2 = FIXTURES.find((f) => f.id === 'd2');
const MP4 = d1?.media[0];
if (!d1 || !d2 || !MP4) throw new Error('fixture catalog changed');

async function download(
  t: {
    context: BrowserContext;
    extensionId: string;
    serviceWorker: Worker;
    fixtures: { page: (id: string, p?: Protection[]) => string };
  },
  pageId: string,
  path: string,
  method: 'browser' | 'parallel',
  protect: Protection[] = [],
): Promise<{ job: Job; tabId: number }> {
  const { tabId, media } = await detected(
    t.context,
    t.serviceWorker,
    t.extensionId,
    t.fixtures.page(pageId, protect),
    path,
  );
  const job = await call<Job>(t.context, t.extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
    method,
  });
  return { job, tabId };
}

for (const method of ['browser', 'parallel'] as const) {
  test.describe(`${method} method`, () => {
    const items =
      method === 'browser'
        ? [...d1.media, ...d2.media]
        : [d1.media[0], d1.media[1], d1.media[5], d2.media[0]];
    for (const item of items) {
      if (!item) continue;
      test(`${item.path} downloads and probes as its source`, async ({
        context,
        extensionId,
        serviceWorker,
        fixtures,
      }) => {
        const t = { context, extensionId, serviceWorker, fixtures };
        const page = item.path.startsWith('d2/') ? 'd2' : 'd1';
        const { job } = await download(t, page, item.path, method);
        expect(job.method).toBe(method);
        await expectProbes(await finished(t.context, t.extensionId, job.id), item.expect);
        if (method === 'parallel')
          await expect.poll(() => spoolEntries(t.context, t.extensionId)).not.toContain(job.id);
      });
    }

    for (const protect of [
      ['referer'],
      ['cookie'],
      ['signed'],
      ['origin'],
      ['referer', 'cookie'],
    ] as Protection[][]) {
      test(`protected by ${protect.join('+')}: page headers/cookies are replayed`, async ({
        context,
        extensionId,
        serviceWorker,
        fixtures,
      }) => {
        const t = { context, extensionId, serviceWorker, fixtures };
        if (protect.includes('cookie')) {
          const login = await t.context.newPage();
          await login.goto(`${t.fixtures.page('d1').split('/p/')[0]}/login`);
          await login.click('#login');
        }
        const { job } = await download(t, 'd1', MP4.path, method, protect);
        await expectProbes(await finished(t.context, t.extensionId, job.id), MP4.expect);
      });
    }

    test('pause keeps progress, resume completes the same file', async ({
      context,
      extensionId,
      serviceWorker,
      fixtures,
    }) => {
      const t = { context, extensionId, serviceWorker, fixtures };
      const { job } = await download(t, 'd1', 'd1/video.mkv', method, ['slow']);
      await expect
        .poll(
          async () =>
            (await call<Job[]>(t.context, t.extensionId, 'downloads.list')).find(
              (j) => j.id === job.id,
            )?.bytes.done ?? 0,
        )
        .toBeGreaterThan(0);
      const paused = await call<Job>(t.context, t.extensionId, 'downloads.pause', {
        jobId: job.id,
      });
      expect(paused.state).toBe('paused');
      const at = paused.bytes.done;
      await new Promise((r) => setTimeout(r, 1500));
      const still = (await call<Job[]>(t.context, t.extensionId, 'downloads.list')).find(
        (j) => j.id === job.id,
      );
      expect(still?.state).toBe('paused');
      expect(still?.bytes.done ?? 0).toBeLessThanOrEqual(at + 512 * 1024);
      await call<Job>(t.context, t.extensionId, 'downloads.resume', { jobId: job.id });
      await expectProbes(
        await finished(t.context, t.extensionId, job.id),
        d1.media[3]?.expect ?? MP4.expect,
      );
    });

    test('cancel stops the job; retry downloads it again', async ({
      context,
      extensionId,
      serviceWorker,
      fixtures,
    }) => {
      const t = { context, extensionId, serviceWorker, fixtures };
      const { job } = await download(t, 'd1', MP4.path, method, ['slow']);
      await expect
        .poll(
          async () =>
            (await call<Job[]>(t.context, t.extensionId, 'downloads.list')).find(
              (j) => j.id === job.id,
            )?.state,
        )
        .toBe('running');
      const canceled = await call<Job>(t.context, t.extensionId, 'downloads.cancel', {
        jobId: job.id,
      });
      expect(canceled.state).toBe('canceled');
      await new Promise((r) => setTimeout(r, 500));
      expect(
        (await call<Job[]>(t.context, t.extensionId, 'downloads.list')).find((j) => j.id === job.id)
          ?.state,
      ).toBe('canceled');
      await call<Job>(t.context, t.extensionId, 'downloads.retry', { jobId: job.id });
      await expectProbes(await finished(t.context, t.extensionId, job.id), MP4.expect);
    });

    test('a service-worker restart mid-download does not lose the job', async ({
      context,
      extensionId,
      serviceWorker,
      fixtures,
    }) => {
      const t = { context, extensionId, serviceWorker, fixtures };
      const { job, tabId } = await download(t, 'd1', MP4.path, method, ['slow']);
      expect(tabId).toBeGreaterThan(0);
      await expect
        .poll(
          async () =>
            (await call<Job[]>(t.context, t.extensionId, 'downloads.list')).find(
              (j) => j.id === job.id,
            )?.bytes.done ?? 0,
        )
        .toBeGreaterThan(0);
      const page = t.context.pages()[0] ?? (await t.context.newPage());
      const cdp = await t.context.newCDPSession(page);
      const { targetInfos } = await cdp.send('Target.getTargets');
      const sw = targetInfos.find(
        (x) => x.type === 'service_worker' && x.url.includes(t.extensionId),
      );
      await cdp.send('Target.closeTarget', { targetId: sw?.targetId ?? '' });
      await expectProbes(await finished(t.context, t.extensionId, job.id), MP4.expect);
    });
  });
}

test('a refused browser download leaves no failed entry in Chrome; the host goes parallel next time', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { job, tabId } = await download(t, 'd1', MP4.path, 'browser', ['referer']);
  const done = await finished(t.context, t.extensionId, job.id);
  expect(done.method).toBe('parallel');
  expect(done.note).toContain('Switched to parallel download');
  await expectProbes(done, MP4.expect);
  // Owner, 2026-10-02: "a failed download was saved in the browser's downloads at once".
  // (The browser is shared: other tests' canceled downloads stay listed, so match this URL.)
  const refused = () =>
    serviceWorker.evaluate(
      (url) => chrome.downloads.search({ url, state: 'interrupted' }),
      done.url,
    );
  await expect.poll(refused).toHaveLength(0);
  // No method asked: the default (browser) is skipped for a host that refused it.
  const list = await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', { tabId });
  const media = list.find((m) => m.sources[0]?.url.includes(`/${MP4.path}`));
  const second = await call<Job>(t.context, t.extensionId, 'downloads.start', {
    tabId,
    mediaId: media?.id,
  });
  expect(second.method).toBe('parallel');
  const again = await finished(t.context, t.extensionId, second.id);
  expect(again.note).toBeUndefined();
  await expectProbes(again, MP4.expect);
  expect(await refused()).toHaveLength(0);
});

test('parallel method survives the rate limit (429 → backoff)', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { job } = await download(t, 'd1', 'd1/video.mkv', 'parallel', ['ratelimit']);
  await expectProbes(
    await finished(t.context, t.extensionId, job.id, 60_000),
    d1.media[3]?.expect ?? MP4.expect,
  );
});

test('an expired signed URL fails the job with the server error', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const page = await t.context.newPage();
  await page.goto(`${t.fixtures.page('d1', ['signed'])}&ttl=2`);
  await fixtureState(page);
  const tabId = await tabIdOf(t.serviceWorker, page);
  let media: Media | undefined;
  await expect
    .poll(async () => {
      media = (
        await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', { tabId })
      ).find((m) => m.sources[0]?.url.endsWith('/d1/video.mp4'));
      return !!media;
    })
    .toBe(true);
  await new Promise((r) => setTimeout(r, 2500));
  const job = await call<Job>(t.context, t.extensionId, 'downloads.start', {
    tabId,
    mediaId: media?.id,
    method: 'parallel',
  });
  const done = await finished(t.context, t.extensionId, job.id);
  expect(done.state).toBe('failed');
  expect(done.error).toContain('410');
});

test('no more than maxJobs run at once; the rest queue', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const page = await t.context.newPage();
  await page.goto(t.fixtures.page('d1', ['slow']));
  await fixtureState(page);
  const tabId = await tabIdOf(t.serviceWorker, page);
  let list: Media[] = [];
  await expect
    .poll(async () => {
      list = await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', { tabId });
      return list.length;
    })
    .toBe(8);
  const jobs = await Promise.all(
    list.map((m) =>
      call<Job>(t.context, t.extensionId, 'downloads.start', {
        tabId,
        mediaId: m.id,
        method: 'browser',
      }),
    ),
  );
  const ids = new Set(jobs.map((j) => j.id));
  let maxRunning = 0;
  await expect
    .poll(
      async () => {
        const mine = (await call<Job[]>(t.context, t.extensionId, 'downloads.list')).filter((j) =>
          ids.has(j.id),
        );
        maxRunning = Math.max(maxRunning, mine.filter((j) => j.state === 'running').length);
        return mine.every((j) => j.state === 'done');
      },
      { timeout: 60_000, intervals: [250] },
    )
    .toBe(true);
  expect(maxRunning).toBe(3);
});

test('DRM and not-yet-supported sources are refused with a reason', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { tabId, media } = await detected(
    t.context,
    t.serviceWorker,
    t.extensionId,
    t.fixtures.page('d12'),
    'd12/manifest.mpd',
  );
  await expect
    .poll(
      async () =>
        (await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', { tabId }))[0]?.drm,
    )
    .toBe(true);
  const drm = await capability(t.context, t.extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
  });
  expect(drm).toEqual({ ok: false, error: 'Error: Protected (DRM): not downloadable' });
});

test('filenames: page title for one video, page title + file name for several', async ({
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
  let list: Media[] = [];
  await expect
    .poll(async () => {
      list = await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', { tabId });
      return list.length;
    })
    .toBe(8);
  const mp4 = list.find((m) => m.sources[0]?.url.endsWith('/d1/video.mp4'));
  const job = await call<Job>(t.context, t.extensionId, 'downloads.start', {
    tabId,
    mediaId: mp4?.id,
  });
  expect(job.filename).toBe('Progressive files - video.mp4');
});

test('a <video> with <source> mirrors is one video; a dead mirror falls through; the <h1> names it', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const page = await t.context.newPage();
  await page.goto(t.fixtures.page('d1-mirrors'));
  await fixtureState(page);
  const tabId = await tabIdOf(t.serviceWorker, page);
  let list: Media[] = [];
  await expect
    .poll(async () => {
      list = await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', { tabId });
      return list[0]?.sources.length ?? 0;
    })
    .toBe(2);
  expect(list).toHaveLength(1);
  expect(list[0]?.sources[0]?.url).toContain('/gone/video.mp4');
  const job = await call<Job>(t.context, t.extensionId, 'downloads.start', {
    tabId,
    mediaId: list[0]?.id,
  });
  expect(job.filename).toBe('A Fixture Show! Episode 7.mp4');
  const done = await finished(t.context, t.extensionId, job.id);
  expect(done.note).toContain('trying the mirror');
  await expectProbes(done, MP4.expect);
});
