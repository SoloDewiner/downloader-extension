/// <reference types="chrome" />
// Plan 024 proof, not part of the routine suite (DLEXT_BIG=1, on `main` only): ~2 GB jobs
// complete inside the 2 GB container while the offscreen heap stays small, because pieces,
// parts and the muxed output live on disk (spool.ts). Writes docs-ready numbers to the log.
import { closeSync, existsSync, openSync, readFileSync, readSync, rmSync, statSync } from 'node:fs';
import type { Job, Media } from '@downloader-extension/core';
import type { BrowserContext } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { call, finished, spoolEntries, tabIdOf } from './helpers.ts';

test.skip(
  !process.env.DLEXT_BIG && !process.env.DLEXT_LONG,
  'set DLEXT_BIG=1 / DLEXT_LONG=1 (runs on main only)',
);

const LOOPS = Number(process.env.DLEXT_BIG_LOOPS ?? 620); // × ~3.3 MB ≈ 2 GB of HLS
const MB = Number(process.env.DLEXT_BIG_MB ?? 2048);

/** Container memory not backed by files (cgroup v2), i.e. what can't be reclaimed. */
function anonBytes(): number | undefined {
  try {
    const stat = readFileSync('/sys/fs/cgroup/memory.stat', 'utf8');
    return Number(/^anon (\d+)$/m.exec(stat)?.[1]);
  } catch {
    return undefined;
  }
}

async function offscreenHeap(context: BrowserContext, extensionId: string): Promise<number> {
  const page = context
    .pages()
    .find((p) => p.url().startsWith(`chrome-extension://${extensionId}/`));
  if (!page) return 0;
  const r = (await page
    .evaluate(() => chrome.runtime.sendMessage({ offscreen: 'memory' }))
    .catch(() => undefined)) as { heap?: number } | undefined;
  return r?.heap ?? 0;
}

async function bigJob(
  t: {
    context: BrowserContext;
    extensionId: string;
    serviceWorker: import('@playwright/test').Worker;
    fixtures: { origin: string };
  },
  link: string,
  method?: 'parallel',
  query = `loops=${LOOPS}&mb=${MB}`,
): Promise<{ job: Job; peakHeap: number; peakAnon: number; seconds: number; restarts: number }> {
  const page = await t.context.newPage();
  await page.goto(`${t.fixtures.origin}/p/big?${query}`);
  const tabId = await tabIdOf(t.serviceWorker, page);
  let media: Media | undefined;
  await expect
    .poll(
      async () => {
        const list = await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', {
          tabId,
        });
        media = list.find(
          (m) => m.sources[0]?.url.includes(link) && (m.kind !== 'hls' || m.duration),
        );
        return !!media;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  console.log(`big: page ${page.url()} → media ${media?.sources[0]?.url}`);
  const started = Date.now();
  const job = await call<Job>(t.context, t.extensionId, 'downloads.start', {
    tabId,
    mediaId: media?.id,
    ...(method ? { method } : {}),
  });
  let peakHeap = 0;
  let peakAnon = 0;
  let peakAt = '';
  const heapLog: string[] = [];
  let restarts = 0;
  const sampler = setInterval(async () => {
    const heap = await offscreenHeap(t.context, t.extensionId);
    const j = (await call<Job[]>(t.context, t.extensionId, 'downloads.list').catch(() => [])).find(
      (x) => x.id === job.id,
    );
    const phase = j?.segments
      ? `${j.segments.phase} ${j.segments.done}/${j.segments.total}`
      : `${j?.bytes.done ?? 0} B`;
    heapLog.push(`${(heap / 2 ** 20).toFixed(0)}@${phase}`);
    if (heap > peakHeap) {
      peakHeap = heap;
      peakAt = phase;
    }
    peakAnon = Math.max(peakAnon, anonBytes() ?? 0);
  }, 2000);
  // Stop the service worker every minute: the offscreen document must carry the job alone.
  const killer = setInterval(async () => {
    const cdp = await t.context.newCDPSession(page);
    const { targetInfos } = await cdp.send('Target.getTargets');
    const sw = targetInfos.find(
      (x) => x.type === 'service_worker' && x.url.includes(t.extensionId),
    );
    if (sw) {
      await cdp.send('Target.closeTarget', { targetId: sw.targetId }).catch(() => {});
      restarts++;
    }
    await cdp.detach().catch(() => {});
  }, 60_000);
  try {
    const done = await finished(t.context, t.extensionId, job.id, 45 * 60_000);
    const seconds = Math.round((Date.now() - started) / 1000);
    console.log(
      `big ${link}: ${done.state} ${done.error ?? ''} in ${seconds} s, ${((done.bytes.total ?? 0) / 2 ** 20).toFixed(0)} MiB, peak offscreen heap ${(peakHeap / 2 ** 20).toFixed(0)} MiB (${peakAt}), peak container anon ${(peakAnon / 2 ** 20).toFixed(0)} MiB, worker stopped ${restarts}×`,
    );
    console.log(`heap MiB@phase: ${heapLog.join(' ')}`);
    return { job: done, peakHeap, peakAnon, seconds, restarts };
  } finally {
    clearInterval(sampler);
    clearInterval(killer);
  }
}

test('a 30-minute job: the offscreen document outlives every worker stop', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.skip(!process.env.DLEXT_LONG, 'DLEXT_LONG=1');
  test.setTimeout(50 * 60_000);
  const t = { context, extensionId, serviceWorker, fixtures };
  // 33 loops ≈ 110 MB at 16 KB/s per connection, 4 connections: ≈ 30 min, almost no CPU.
  const { job, seconds, restarts } = await bigJob(
    t,
    'big/index.m3u8',
    undefined,
    'loops=33&protect=trickle',
  );
  try {
    expect(job.state, job.error).toBe('done');
    expect(seconds).toBeGreaterThan(25 * 60);
    expect(restarts).toBeGreaterThan(20);
    expect(Math.abs((job.duration ?? 0) - 33 * 20)).toBeLessThan(10);
  } finally {
    if (job.path && existsSync(job.path)) rmSync(job.path);
  }
});

test('≈2 GB HLS job streams to disk: completes, heap stays small, spool emptied', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.skip(!process.env.DLEXT_BIG, 'DLEXT_BIG=1');
  test.setTimeout(50 * 60_000);
  const t = { context, extensionId, serviceWorker, fixtures };
  const { job, peakHeap } = await bigJob(t, 'big/index.m3u8');
  try {
    expect(job.state, job.error).toBe('done');
    expect(statSync(job.path ?? '').size).toBeGreaterThan(1.8 * 2 ** 30);
    expect(Math.abs((job.duration ?? 0) - LOOPS * 20)).toBeLessThan(LOOPS * 0.2 + 2);
    expect(peakHeap).toBeLessThan(256 * 2 ** 20);
    await expect.poll(() => spoolEntries(context, extensionId)).not.toContain(job.id);
  } finally {
    if (job.path && existsSync(job.path)) rmSync(job.path);
  }
});

test('2 GB direct file, parallel method: parts spooled, bytes verified, heap stays small', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.skip(!process.env.DLEXT_BIG, 'DLEXT_BIG=1');
  test.setTimeout(50 * 60_000);
  const t = { context, extensionId, serviceWorker, fixtures };
  const { job, peakHeap } = await bigJob(t, 'big/file.mp4', 'parallel');
  try {
    expect(job.state, job.error).toBe('done');
    const size = statSync(job.path ?? '').size;
    expect(size).toBe(MB * 2 ** 20);
    // Spot-check the pattern at part boundaries and random offsets.
    const fd = openSync(job.path ?? '', 'r');
    const buf = Buffer.alloc(1);
    for (const at of [0, 16 * 2 ** 20 - 1, 16 * 2 ** 20, size / 2, size - 1, 123_456_789]) {
      readSync(fd, buf, 0, 1, at);
      expect(buf[0]).toBe((at * 31 + (at >>> 16)) & 0xff);
    }
    closeSync(fd);
    expect(peakHeap).toBeLessThan(256 * 2 ** 20);
    await expect.poll(() => spoolEntries(context, extensionId)).not.toContain(job.id);
  } finally {
    if (job.path && existsSync(job.path)) rmSync(job.path);
  }
});
