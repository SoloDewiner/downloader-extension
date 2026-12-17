/// <reference types="chrome" />
// Plan 042: the file type of a save — MP4 / MKV / WebM for video, M4A / Opus / MP3 for sound —
// on a stream (HLS) and on plain files, each probed (learnings/004). Plan 047: video only.

import type { Job, Media } from '@downloader-extension/core';
import { type Probe, probe } from '@downloader-extension/fixtures';
import type { BrowserContext, Worker } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { call, detected, finished } from './helpers.ts';

interface T {
  context: BrowserContext;
  extensionId: string;
  serviceWorker: Worker;
  fixtures: { page: (id: string) => string };
}

async function save(
  t: T,
  pageId: string,
  path: string,
  input: Record<string, unknown>,
): Promise<{ job: Job; info: Probe; ms: number }> {
  const { tabId, media } = await detected(
    t.context,
    t.serviceWorker,
    t.extensionId,
    t.fixtures.page(pageId),
    path,
  );
  if (path.endsWith('.m3u8'))
    await expect
      .poll(async () => {
        const list = await call<Media[]>(t.context, t.extensionId, 'detection.listMedia', {
          tabId,
        });
        return list.find((m) => m.id === media.id)?.duration !== undefined;
      })
      .toBe(true);
  const at = Date.now();
  const started = await call<Job>(t.context, t.extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
    ...input,
  });
  const job = await finished(t.context, t.extensionId, started.id, 90_000);
  const ms = Date.now() - at;
  expect(job.state, job.error).toBe('done');
  const info = await probe(job.path ?? '');
  console.log(
    `output ${pageId} ${JSON.stringify(input)} → ${job.filename} in ${ms} ms | ${info.format} | ${info.streams.map((s) => `${s.type}:${s.codec}`).join(' ')} | ${info.duration.toFixed(2)} s | ${job.note ?? ''}`,
  );
  return { job, info, ms };
}

const kinds = (info: Probe) => info.streams.map((s) => `${s.type}:${s.codec}`).sort();
const HLS = 'd4/master.m3u8';

test.describe('a stream (HLS, H.264 + AAC)', () => {
  test('MKV: the same picture and sound in a Matroska file', async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    const { job, info } = await save(t, 'd4', HLS, { container: 'mkv' });
    expect(job.filename).toMatch(/\.mkv$/);
    expect(info.format).toContain('matroska');
    expect(kinds(info)).toEqual(['audio:aac', 'video:h264']);
    expect(info.duration).toBeGreaterThan(19);
  });

  test('MP4 asked for: MP4', async ({ context, extensionId, serviceWorker, fixtures }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    const { job, info } = await save(t, 'd4', HLS, { container: 'mp4' });
    expect(job.filename).toMatch(/\.mp4$/);
    expect(info.format).toContain('mp4');
  });

  test('WebM cannot hold H.264: saved as MP4, and the download says why', async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    const { job, info } = await save(t, 'd4', HLS, { container: 'webm' });
    expect(job.filename).toMatch(/\.mp4$/);
    expect(info.format).toContain('mp4');
    expect(job.note).toContain("can't be stored in WebM");
    expect(job.note).toContain('saved as MP4');
  });

  test('audio as MP3: the sound is converted, full length', async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    const { job, info } = await save(t, 'd4', HLS, { audioOnly: true, audioFormat: 'mp3' });
    expect(job.filename).toMatch(/\.mp3$/);
    expect(kinds(info)).toEqual(['audio:mp3']);
    expect(info.duration).toBeGreaterThan(19);
    expect(info.duration).toBeLessThan(21);
  });

  test('audio as Opus: converted, saved as .opus', async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    const { job, info } = await save(t, 'd4', HLS, { audioOnly: true, audioFormat: 'opus' });
    expect(job.filename).toMatch(/\.opus$/);
    expect(kinds(info)).toEqual(['audio:opus']);
    expect(info.duration).toBeGreaterThan(19);
  });

  test('audio as M4A: the AAC as it was sent', async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    const { job, info } = await save(t, 'd4', HLS, { audioOnly: true, audioFormat: 'm4a' });
    expect(job.filename).toMatch(/\.m4a$/);
    expect(kinds(info)).toEqual(['audio:aac']);
  });

  test('video only: no sound in the file (plan 047)', async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    const { info } = await save(t, 'd4', HLS, { videoOnly: true });
    expect(kinds(info)).toEqual(['video:h264']);
  });

  test('the setting decides when the download does not', async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    await call(t.context, t.extensionId, 'settings.update', { download: { container: 'mkv' } });
    try {
      const { job, info } = await save(t, 'd4', HLS, {});
      expect(job.filename).toMatch(/\.mkv$/);
      expect(info.format).toContain('matroska');
    } finally {
      await call(t.context, t.extensionId, 'settings.reset');
    }
  });
});

test.describe('a plain file', () => {
  test('MP4 saved as MKV: fetched by the extension and rewritten', async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    const { job, info } = await save(t, 'd1', 'd1/video.mp4', { container: 'mkv' });
    expect(job.filename).toMatch(/\.mkv$/);
    expect(job.method).toBe('parallel');
    expect(info.format).toContain('matroska');
    expect(kinds(info)).toEqual(['audio:aac', 'video:h264']);
  });

  test('MP4 → its sound as MP3', async ({ context, extensionId, serviceWorker, fixtures }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    const { job, info } = await save(t, 'd1', 'd1/video.mp4', {
      audioOnly: true,
      audioFormat: 'mp3',
    });
    expect(job.filename).toMatch(/\.mp3$/);
    expect(kinds(info)).toEqual(['audio:mp3']);
    expect(info.duration).toBeGreaterThan(19);
  });

  test('WebM → its sound, automatic: the Opus as it was sent', async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    const { job, info } = await save(t, 'd1', 'd1/video.webm', { audioOnly: true });
    expect(job.filename).toMatch(/\.opus$/);
    expect(kinds(info)).toEqual(['audio:opus']);
  });

  test('nothing asked: the file as it is, even when the setting names another type', async ({
    context,
    extensionId,
    serviceWorker,
    fixtures,
  }) => {
    const t = { context, extensionId, serviceWorker, fixtures };
    await call(t.context, t.extensionId, 'settings.update', { download: { container: 'mkv' } });
    try {
      const { job, info } = await save(t, 'd1', 'd1/video.mp4', {});
      expect(job.filename).toMatch(/\.mp4$/);
      expect(job.stream).toBeUndefined();
      expect(info.format).toContain('mp4');
    } finally {
      await call(t.context, t.extensionId, 'settings.reset');
    }
  });
});
