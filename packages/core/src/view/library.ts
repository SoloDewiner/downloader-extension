// What the Downloads page shows (plan 013): one row per job — active ones with progress, the
// rest as the library — plus search and filters. Pure, unit-tested, rendered by the board too.
import type { Job } from '../download/job.ts';
import { formatBytes, formatDuration, progressOf } from './card.ts';

export type RowState = 'active' | 'done' | 'failed' | 'canceled';

export interface Row {
  id: string;
  title: string;
  site: string;
  pageUrl?: string;
  state: RowState;
  /** Raw job state for controls. */
  jobState: Job['state'];
  method: Job['method'];
  /** "MP4 · 1080p · 23:40 · 169 MB" */
  facts: string;
  progress?: { ratio?: number; text: string };
  note?: string;
  error?: string;
  path?: string;
  /** "Today 14:05", "Mar 3" */
  when: string;
  at: number;
  downloadId?: number;
  thumbnail?: string;
}

function site(job: Job): string {
  try {
    return new URL(job.page?.url ?? job.url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function whenOf(at: number, now = Date.now()): string {
  const d = new Date(at);
  const today = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === today.toDateString()) return `Today ${hm}`;
  const y = new Date(now - 86_400_000);
  if (d.toDateString() === y.toDateString()) return `Yesterday ${hm}`;
  return d.toLocaleDateString('en', {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
  });
}

export function rowFor(job: Job, now = Date.now()): Row {
  const state: RowState = ['queued', 'running', 'paused'].includes(job.state)
    ? 'active'
    : (job.state as RowState);
  const ext = /\.([a-z0-9]+)$/i.exec(job.filename)?.[1]?.toUpperCase();
  const height = /\[(\d{3,4})p\]/.exec(job.filename)?.[1];
  const size = formatBytes(job.bytes.total ?? (state === 'done' ? job.bytes.done : undefined));
  const facts = [ext, height ? `${height}p` : undefined, formatDuration(job.duration), size]
    .filter(Boolean)
    .join(' · ');
  const r: Row = {
    id: job.id,
    title: job.title ?? job.filename,
    site: site(job),
    state,
    jobState: job.state,
    method: job.method,
    facts,
    when: whenOf(job.createdAt, now),
    at: job.createdAt,
  };
  if (job.page?.url) r.pageUrl = job.page.url;
  if (state === 'active') r.progress = progressOf(job);
  if (job.note) r.note = job.note;
  if (job.error) r.error = job.error;
  if (job.path) r.path = job.path;
  if (job.downloadId !== undefined) r.downloadId = job.downloadId;
  if (job.page?.thumbnail) r.thumbnail = job.page.thumbnail;
  return r;
}

export type RowFilter = 'all' | 'active' | 'done' | 'failed';

/** Active first (oldest first, the order they run), then the library newest first. */
export function rowsFor(
  jobs: Job[],
  filter: RowFilter = 'all',
  query = '',
  now = Date.now(),
): Row[] {
  const q = query.trim().toLowerCase();
  return jobs
    .map((j) => rowFor(j, now))
    .filter(
      (r) =>
        filter === 'all' ||
        (filter === 'failed' ? r.state === 'failed' || r.state === 'canceled' : r.state === filter),
    )
    .filter((r) => !q || `${r.title} ${r.site} ${r.path ?? ''}`.toLowerCase().includes(q))
    .sort((a, b) =>
      a.state === 'active' && b.state === 'active'
        ? a.at - b.at
        : Number(b.state === 'active') - Number(a.state === 'active') || b.at - a.at,
    );
}

export function counts(jobs: Job[]): Record<RowFilter, number> {
  const rows = jobs.map((j) => rowFor(j));
  return {
    all: rows.length,
    active: rows.filter((r) => r.state === 'active').length,
    done: rows.filter((r) => r.state === 'done').length,
    failed: rows.filter((r) => r.state === 'failed' || r.state === 'canceled').length,
  };
}
