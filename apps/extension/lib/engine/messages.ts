// Service worker ↔ offscreen document messages for the offscreen engines. Internal, not
// capabilities.
import type { Job } from '@downloader-extension/core';

export type ToOffscreen =
  | {
      offscreen: 'start';
      job: Job;
      connections: number;
      perHost: number;
      retries: number;
      /** bytes per second, 0 = none */
      speedLimit: number;
    }
  /** The speed limit changed while jobs run. */
  | { offscreen: 'limit'; speedLimit: number }
  /** `finish`: a live recording stops capturing and saves what it has. */
  | { offscreen: 'stop'; jobId: string; reason: 'pause' | 'cancel' | 'finish' }
  /** Tab capture (plan 027): record this stream id; stop (finish or discard) a running one. */
  | { offscreen: 'tabcapture'; jobId: string; streamId: string }
  | { offscreen: 'tabcapture-stop'; job: Job; discard?: boolean }
  /** A finished MSE recording: build the file from the job's spool (plan 010). */
  | { offscreen: 'assemble'; job: Job }
  /**
   * Save a blob URL under this name by clicking an anchor's `download` attribute here. Chrome
   * ignores `chrome.downloads.download`'s `filename` for a blob URL (Chromium 579563), so the
   * document that owns the blob must name it. The worker reads the download id itself: this
   * document has no `chrome.downloads` API.
   */
  | { offscreen: 'save'; url: string; filename: string }
  /** Chrome has the file: free the blob URL and, with `jobId`, the job's spool. */
  | { offscreen: 'revoke'; url: string; jobId?: string }
  | { offscreen: 'status' }
  /** Diagnostics: the document's JS heap (bytes), for memory budgets (plan 024). */
  | { offscreen: 'memory' };

export type FromOffscreen =
  /**
   * Whole file assembled in a Blob; the worker hands `url` to chrome.downloads. `ext` is the
   * container the muxer chose (segmented jobs); `extras` are sidecar files saved beside it.
   */
  | {
      engine: 'assembled';
      jobId: string;
      url: string;
      ext?: string;
      /** Height actually written, so the name's [720p] tells the truth. */
      height?: number;
      extras?: { url: string; suffix: string }[];
    }
  | { engine: 'failed'; jobId: string; error: string }
  /** The job is about to fetch from these hosts: extend its header rule, then reply. */
  | { engine: 'hosts'; jobId: string; hosts: string[] };

export const isToOffscreen = (m: unknown): m is ToOffscreen =>
  typeof m === 'object' && m !== null && 'offscreen' in m;
export const isFromOffscreen = (m: unknown): m is FromOffscreen =>
  typeof m === 'object' && m !== null && 'engine' in m;
