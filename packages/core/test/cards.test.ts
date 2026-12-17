// Plan 126: a job whose page is not in front gets its own row, so closing the tab never makes
// a running download look like it never existed.
import { describe, expect, test } from 'vitest';
import { elsewhereCards, type Job, jobCard } from '../src/index.ts';

const job = (over: Partial<Job> = {}): Job => ({
  id: 'j1',
  createdAt: 1000,
  updatedAt: 1000,
  state: 'running',
  kind: 'file',
  method: 'parallel',
  url: 'https://cdn.test/video.mp4',
  headers: {},
  filename: 'A Fixture Show.mp4',
  tabId: 7,
  title: 'A Fixture Show',
  page: { url: 'https://site.test/watch', title: 'A Fixture Show' },
  bytes: { done: 10, total: 100 },
  attempts: 1,
  ...over,
});

describe('elsewhereCards', () => {
  test('an active job with no card on this page gets a row', () => {
    const [card] = elsewhereCards([job()], new Set());
    expect(card?.job?.id).toBe('j1');
    expect(card?.title).toBe('A Fixture Show');
    expect(card?.source).toBe('site.test');
  });

  test('a job the page already shows is not repeated', () => {
    expect(elsewhereCards([job()], new Set(['j1']))).toEqual([]);
  });

  test('only what is still going gets a row: a finished file is in Downloads', () => {
    expect(elsewhereCards([job({ state: 'done' })], new Set())).toEqual([]);
    expect(elsewhereCards([job({ state: 'failed' })], new Set())).toEqual([]);
    expect(elsewhereCards([job({ state: 'canceled' })], new Set())).toEqual([]);
    expect(elsewhereCards([job({ state: 'queued' })], new Set())).toHaveLength(1);
    expect(elsewhereCards([job({ state: 'paused' })], new Set())).toHaveLength(1);
  });

  test('newest first', () => {
    const rows = elsewhereCards(
      [job({ id: 'old', createdAt: 1 }), job({ id: 'new', createdAt: 9 })],
      new Set(),
    );
    expect(rows.map((c) => c.job?.id)).toEqual(['new', 'old']);
  });

  test('a job with no page title still has a name', () => {
    const { title: _untitled, ...bare } = job();
    const [card] = elsewhereCards([bare as Job], new Set());
    expect(card?.title).toBe('A Fixture Show.mp4');
  });
});

describe('jobCard', () => {
  test('a recording stays a recording, a download is a download', () => {
    expect(jobCard(job({ method: 'record' })).action).toBe('record');
    expect(jobCard(job()).action).toBe('download');
  });
});
