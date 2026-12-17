// Local diagnostics (plan 013, upgraded in plan 068): one event per thing the extension did —
// a job's steps, every Chrome download it created and what Chrome said about it, what detection
// found and why a find was hidden, what the popup was asked to do, and uncaught errors. Every
// row carries the ids that tie it together (tab, media, job, Chrome download). Stays on the
// machine; exported as JSON when reporting a problem. Never holds cookies or auth headers.
import type { Job } from './job.ts';

/** Where the event comes from. */
export type EventArea = 'job' | 'chrome' | 'detect' | 'popup' | 'player' | 'error' | 'system';

/** `trace` rows are written only with the verbose log on (settings.diagnostics.traces). */
export type EventLevel = 'info' | 'trace' | 'warn' | 'error';

export type EventType =
  // job (plan 013)
  | 'start'
  | 'switch'
  | 'mirror'
  | 'done'
  | 'failed'
  | 'canceled'
  // job: which route it took and why; the engine's own steps
  | 'route'
  | 'step'
  // chrome.downloads: a download we asked for, and Chrome's own changes to any download
  | 'save'
  | 'chrome-created'
  | 'chrome-changed'
  // detection
  | 'media-new'
  | 'media-changed'
  | 'media-hidden'
  | 'sniff'
  // popup / pages
  | 'action'
  // anything that threw
  | 'error'
  // worker lifecycle, tab reloads we caused
  | 'worker-start'
  | 'tab-reload';

export interface DiagEvent {
  id?: number;
  /** epoch ms */
  at: number;
  /** Older rows (plan 013) have no area: they are all `job`. */
  area?: EventArea;
  level?: EventLevel;
  type: EventType;
  jobId?: string;
  tabId?: number;
  mediaId?: string;
  /** chrome.downloads id */
  downloadId?: number;
  /** The page's site (host), not its URL. */
  site?: string;
  kind?: Job['kind'];
  method?: Job['method'];
  /** Why: the note, or the error. */
  detail?: string;
  errorClass?: ErrorClass;
  bytes?: number;
  /** Structured facts (renditions, sources, the click's choices, a stack …). */
  data?: Record<string, unknown>;
}

export type ErrorClass = 'http-4xx' | 'http-5xx' | 'network' | 'drm' | 'format' | 'disk' | 'other';

/** A coarse class for an error message, for counting what goes wrong where. */
export function errorClass(error: string): ErrorClass {
  if (/HTTP 4\d\d|SERVER_FORBIDDEN|SERVER_UNAUTHORIZED|SERVER_BAD_CONTENT|410|403|401/i.test(error))
    return 'http-4xx';
  if (/HTTP 5\d\d|SERVER_FAILED/i.test(error)) return 'http-5xx';
  if (/NETWORK_|Failed to fetch|timed? ?out|TypeError: fetch/i.test(error)) return 'network';
  if (/DRM|Protected/i.test(error)) return 'drm';
  if (/codec|demux|mux|parse|playlist|manifest|no .*track/i.test(error)) return 'format';
  if (/FILE_|disk|quota|space/i.test(error)) return 'disk';
  return 'other';
}

export function eventFor(
  job: Job,
  type: EventType,
  detail?: string,
  data?: Record<string, unknown>,
): DiagEvent {
  const e: DiagEvent = {
    at: Date.now(),
    area: 'job',
    level: type === 'failed' ? 'error' : 'info',
    jobId: job.id,
    type,
    kind: job.kind,
    method: job.method,
  };
  if (job.tabId !== undefined) e.tabId = job.tabId;
  if (job.mediaId) e.mediaId = job.mediaId;
  if (job.downloadId !== undefined) e.downloadId = job.downloadId;
  if (data) e.data = data;
  let site: string | undefined;
  try {
    site = job.page?.url ? new URL(job.page.url).hostname : new URL(job.url).hostname;
  } catch {}
  if (site) e.site = site;
  if (detail) e.detail = detail;
  if (type === 'failed' && detail) e.errorClass = errorClass(detail);
  if (type === 'done') e.bytes = job.bytes.total ?? job.bytes.done;
  return e;
}

/** Host of a URL, or undefined. */
export function siteOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname || undefined;
  } catch {
    return undefined;
  }
}

/** A URL fit for the log: data:/blob: shortened, query values kept (they identify the file) but
 *  the whole string capped. Auth lives in headers, which are never logged. */
export function logUrl(url: string | undefined, max = 300): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('data:'))
    return `${url.slice(0, url.indexOf(',') + 1 || 40)}… (${url.length} chars)`;
  return url.length > max ? `${url.slice(0, max)}…` : url;
}

/** Keeps a free-form value small enough for a log row. */
export function clip(value: unknown, max = 4000): unknown {
  try {
    const s = JSON.stringify(value);
    if (s === undefined || s.length <= max) return value;
    return `${s.slice(0, max)}… (${s.length} chars)`;
  } catch {
    return String(value);
  }
}
