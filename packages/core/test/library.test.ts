// Plan 013: the Downloads page's view model and the diagnostics schema.
import { describe, expect, test } from 'vitest';
import { counts, errorClass, eventFor, type Job, rowFor, rowsFor, whenOf } from '../src/index.ts';

const now = new Date('2026-10-01T15:00:00').getTime();
const job = (id: string, over: Partial<Job>): Job =>
  ({
    id,
    createdAt: now - 1000,
    updatedAt: now,
    state: 'done',
    kind: 'file',
    method: 'parallel',
    url: 'https://cdn.site.me/v.mp4',
    headers: {},
    filename: 'Show Episode 7 [720p].mp4',
    title: 'Show Episode 7',
    page: { url: 'https://www.site.me/watch/7' },
    bytes: { done: 169_433_806, total: 169_433_806 },
    duration: 1420,
    attempts: 1,
    ...over,
  }) as Job;

describe('rows', () => {
  test('a saved file reads as one line of facts', () => {
    const r = rowFor(job('a', {}), now);
    expect(r).toMatchObject({
      title: 'Show Episode 7',
      site: 'site.me',
      state: 'done',
      facts: 'MP4 · 720p · 23:40 · 169 MB',
      when: 'Today 14:59',
    });
  });

  test('active first in run order, then the library newest first; filters and search', () => {
    const jobs = [
      job('old', { createdAt: now - 3 * 86_400_000 }),
      job('run2', { state: 'running', createdAt: now - 10 }),
      job('fail', {
        state: 'failed',
        error: 'HTTP 403',
        createdAt: now - 500,
        title: 'Other clip',
      }),
      job('run1', { state: 'queued', createdAt: now - 20 }),
    ];
    expect(rowsFor(jobs, 'all', '', now).map((r) => r.id)).toEqual(['run1', 'run2', 'fail', 'old']);
    expect(rowsFor(jobs, 'failed', '', now).map((r) => r.id)).toEqual(['fail']);
    expect(rowsFor(jobs, 'all', 'other', now).map((r) => r.id)).toEqual(['fail']);
    expect(counts(jobs)).toEqual({ all: 4, active: 2, done: 1, failed: 1 });
    expect(rowFor(jobs[1] as Job, now).progress?.text).toBeDefined();
  });

  test('dates: today, yesterday, then month day', () => {
    expect(whenOf(now - 86_400_000, now)).toMatch(/^Yesterday /);
    expect(whenOf(now - 5 * 86_400_000, now)).toBe('Sep 26');
  });
});

describe('diagnostics', () => {
  test('errors are classed; events carry site, kind, method — not URLs', () => {
    expect(errorClass('HTTP 403')).toBe('http-4xx');
    expect(errorClass('SERVER_FAILED')).toBe('http-5xx');
    expect(errorClass('TypeError: Failed to fetch')).toBe('network');
    expect(errorClass('Protected (DRM): not downloadable')).toBe('drm');
    const e = eventFor(job('a', {}), 'failed', 'HTTP 410 signed URL expired');
    expect(e).toMatchObject({
      jobId: 'a',
      type: 'failed',
      site: 'www.site.me',
      kind: 'file',
      method: 'parallel',
      errorClass: 'http-4xx',
    });
    expect(JSON.stringify(e)).not.toContain('cdn.site.me/v.mp4');
  });
});
