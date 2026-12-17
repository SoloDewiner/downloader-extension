// A download job: what to fetch, how, where it is, and what the library will remember (R5/R6).
// Persisted (IndexedDB) so a stopped service worker or a reopened manager sees the same state.

import type { Container, SourceHeaders, SourceKind } from '../detect/model.ts';
import type { PageInfo } from '../detect/registry.ts';
import type { OutputChoice, StreamSelection } from '../segments/plan.ts';

export type JobState = 'queued' | 'running' | 'paused' | 'failed' | 'done' | 'canceled';

/** `browser` = chrome.downloads; `parallel` = our ranged downloader (offscreen). Owner: both. */
export type DirectMethod = 'browser' | 'parallel';
/** How a job gets its bytes: a direct method, or recording a player's MSE stream (plan 010). */
export type JobMethod = DirectMethod | 'record';

export interface ByteRangePart {
  start: number;
  /** inclusive */
  end: number;
  done: boolean;
}

export interface Job {
  id: string;
  createdAt: number;
  updatedAt: number;
  state: JobState;
  error?: string;
  /** Kind of the source being downloaded (file in 007; hls/dash/mse from 008/010). */
  kind: SourceKind;
  method: JobMethod;
  url: string;
  headers: SourceHeaders;
  filename: string;
  container?: Container;
  tabId?: number;
  mediaId?: string;
  sourceId?: string;
  /** Snapshot for the library: what it was, where it came from. */
  title?: string;
  duration?: number;
  page?: PageInfo;
  bytes: { done: number; total?: number };
  /** bytes per second, smoothed */
  speed?: number;
  /** chrome.downloads id of the file being written */
  downloadId?: number;
  /** Final path on disk once done. */
  path?: string;
  parts?: ByteRangePart[];
  attempts: number;
  /** Segmented jobs (HLS/DASH, plan 008): the rendition, audio and subtitles picked. */
  stream?: StreamSelection;
  /** Other URLs of the same video (a <video>'s <source> mirrors), tried in order on failure. */
  mirrors?: string[];
  /** A whole-tab capture (plan 027), recorded in the offscreen document. */
  tabCapture?: boolean;
  /** This download's own folder inside Downloads (plan 043); absent = the setting. */
  folder?: string;
  /** This download asks where to save (Chrome's Save As window); absent = the setting. */
  askWhere?: boolean;
  /** Recordings: the file type asked for (plan 042); downloads carry it in `stream.output`. */
  output?: OutputChoice;
  /** Recordings: keep only the sound or only the picture. */
  only?: 'audio' | 'video';
  /** Live recordings (plan 009): start at the live edge, or at the window's oldest segment. */
  liveFrom?: 'now' | 'start';
  /** Segmented jobs: pieces fetched, then seconds muxed. */
  segments?: { phase: 'fetching' | 'muxing'; done: number; total: number };
  /** Files saved beside the main one (subtitle sidecars). */
  extras?: { filename: string; path?: string; downloadId?: number }[];
  /** Why the engine changed course (e.g. switched method), for the manager to show. */
  note?: string;
  /** Session DNR rule replaying the page's headers while the job runs. */
  ruleId?: number;
  /**
   * Plan 101: what was chosen for a YouTube download (quality, sound, subtitles, output), so a
   * direct download YouTube refuses half-way can carry on over its stream route (SABR).
   */
  choice?: Record<string, unknown>;
}

/** Jobs that still occupy or wait for a slot. */
export const ACTIVE_STATES: readonly JobState[] = ['queued', 'running', 'paused'];

/**
 * Splits [0, total) into ranges: at least `parts` (the connections) for big files, one for
 * small ones (none under `minPart`), and never one over `maxPart` — a part is held in memory
 * until it is written to disk (plan 024), so a 2 GB file becomes 128 parts of 16 MB.
 */
export function planParts(
  total: number,
  parts: number,
  minPart = 1024 * 1024,
  maxPart = 16 * 1024 * 1024,
): ByteRangePart[] {
  if (total <= 0) return [];
  const n = Math.max(1, Math.min(parts, Math.ceil(total / minPart)), Math.ceil(total / maxPart));
  const size = Math.ceil(total / n);
  const out: ByteRangePart[] = [];
  for (let start = 0; start < total; start += size)
    out.push({ start, end: Math.min(total, start + size) - 1, done: false });
  return out;
}

/** Exponential backoff with jitter for retry `attempt` (1-based), capped. */
export function backoff(attempt: number, base = 500, cap = 15_000, random = Math.random): number {
  const exp = Math.min(cap, base * 2 ** (attempt - 1));
  return Math.round(exp / 2 + random() * (exp / 2));
}
