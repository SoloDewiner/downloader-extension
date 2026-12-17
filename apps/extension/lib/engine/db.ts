// IndexedDB (Dexie) shared by the service worker, the offscreen document and extension pages:
// jobs survive a stopped worker and are readable live by the manager (plan 013).
import type { Job } from '@downloader-extension/core';
import { type DiagEvent, type EventType, eventFor } from '@downloader-extension/core/event';
import Dexie, { type EntityTable } from 'dexie';
import { diag } from '../diag.ts';

export const db = new Dexie('vidgrab') as Dexie & {
  jobs: EntityTable<Job, 'id'>;
  events: EntityTable<DiagEvent, 'id'>;
};

db.version(1).stores({ jobs: 'id, state, createdAt, downloadId, mediaId' });
// v2 (plan 013): the local diagnostics log. v3 (plan 068): every area, tied by tab and media.
db.version(2).stores({
  jobs: 'id, state, createdAt, downloadId, mediaId',
  events: '++id, at, jobId, type',
});
db.version(3).stores({
  jobs: 'id, state, createdAt, downloadId, mediaId',
  events: '++id, at, jobId, type, area, tabId',
});

/** Appends a diagnostics event for a job (never throws: logging must not break a download). */
export async function logJob(
  job: Job,
  type: EventType,
  detail?: string,
  data?: Record<string, unknown>,
): Promise<void> {
  const { at: _, ...e } = eventFor(job, type, detail, data);
  diag(e);
}

/** Merges fields into a job and stamps updatedAt. */
export async function patchJob(id: string, patch: Partial<Job>): Promise<void> {
  await db.jobs.update(id, { ...patch, updatedAt: Date.now() });
}
