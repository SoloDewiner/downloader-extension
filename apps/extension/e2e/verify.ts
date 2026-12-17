/// <reference types="chrome" />
// Plan 074: the three-layer check every real-site and scenario walk ends with (msg 065:
// «هم خود خروجی‌ها … هم خود وضعیت افزونه … هم وضعیت مرورگر»).
//   1. Outputs — each job's file exists, probes, decodes at its start and end, plays as long as
//      the page said; one file per job (069), never an unplayable one (070).
//   2. Extension — jobs ended as expected; the diagnostics log (068) has no errors, no job that
//      Chrome saved twice, no tab reload; the card's qualities are distinct (071).
//   3. Browser — Chrome's download list: every finished item belongs to a job, none interrupted
//      left behind, nothing saved that nobody asked for.
// Problems are collected, written next to the screenshots as `<name>-verify.json` (learnings/007:
// the evidence is kept and read), and asserted at the end so one run shows every fault at once.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { DiagEvent, Job, Media } from '@downloader-extension/core';
import { probe } from '@downloader-extension/fixtures';
import type { BrowserContext, Worker } from '@playwright/test';
import { expect, SHOTS_DIR } from './fixtures.ts';
import { call } from './helpers.ts';

const run = promisify(execFile);

export interface VerifyInput {
  context: BrowserContext;
  extensionId: string;
  serviceWorker: Worker;
  /** Name for the evidence file. */
  name: string;
  /** Jobs this walk started (ids). */
  jobIds: string[];
  /** Log rows and Chrome downloads from before this are not this walk's. */
  since: number;
  /** The finds the popup showed, for the quality check. */
  media?: Media[];
  /** Expected duration (s) per job id, from the page; ±max(2 s, 2 %). */
  durations?: Record<string, number>;
  /** States the jobs may end in (default: done). */
  states?: Job['state'][];
  /** A recording reloads its tab on purpose (until plan 073 removes it). */
  allowReload?: boolean;
}

export interface VerifyReport {
  name: string;
  problems: string[];
  files: { job: string; path?: string; bytes?: number; duration?: number; streams?: string[] }[];
  chrome: { id: number; state: string; error?: string; file: string; ours: boolean }[];
  log: { errors: number; saves: number; reloads: number };
}

/** Renditions that would show as the same choice: same size, codec family and bitrate class. */
export function sameChoices(m: Media): string[] {
  const seen = new Map<string, string>();
  const out: string[] = [];
  for (const r of m.renditions) {
    const codec = (r.codecs ?? '').split('.')[0] ?? '';
    const kb = r.bandwidth ? Math.round(r.bandwidth / 100_000) : '';
    const key = `${r.width ?? ''}x${r.height ?? ''} ${codec} ${kb}`;
    const prior = seen.get(key);
    if (prior) out.push(`${prior} = ${r.id} (${key.trim()})`);
    else seen.set(key, r.id);
  }
  return out;
}

/** ffmpeg decodes the first and last two seconds without error. */
async function decodes(path: string, duration: number): Promise<string | undefined> {
  const tail = Math.max(0, duration - 2);
  for (const at of duration > 4 ? [0, tail] : [0]) {
    try {
      const { stderr } = await run('ffmpeg', [
        '-v',
        'error',
        '-ss',
        String(at),
        '-i',
        path,
        '-t',
        '2',
        '-f',
        'null',
        '-',
      ]);
      // The null muxer's own complaint about repeated timestamps (MediaRecorder WebM) is not a
      // decoding fault; players ignore it. Nor is H.264's "co located POCs unavailable": a
      // B-frame read right after a seek into FLV — the source file itself says it (plan 100).
      const bad = stderr
        .split('\n')
        .filter(
          (l) =>
            l.trim() &&
            !/non monotonically increasing dts/.test(l) &&
            !/co located POCs unavailable/.test(l),
        );
      if (bad.length) return `decode errors at ${at}s: ${bad.join(' | ').slice(0, 300)}`;
    } catch (e) {
      return `ffmpeg failed at ${at}s: ${String(e).slice(0, 300)}`;
    }
  }
  return undefined;
}

export async function verify(i: VerifyInput): Promise<VerifyReport> {
  const problems: string[] = [];
  const report: VerifyReport = {
    name: i.name,
    problems,
    files: [],
    chrome: [],
    log: { errors: 0, saves: 0, reloads: 0 },
  };
  const states = i.states ?? ['done'];
  const jobs = (await call<Job[]>(i.context, i.extensionId, 'downloads.list')).filter((j) =>
    i.jobIds.includes(j.id),
  );
  if (jobs.length !== i.jobIds.length)
    problems.push(`extension: ${i.jobIds.length - jobs.length} job(s) missing from the list`);

  // --- 1. outputs ---
  for (const job of jobs) {
    if (!states.includes(job.state)) {
      problems.push(`job ${job.filename}: ended ${job.state}${job.error ? ` (${job.error})` : ''}`);
      continue;
    }
    if (job.state !== 'done') continue;
    const path = job.path ?? '';
    const file: VerifyReport['files'][number] = { job: job.filename, path };
    report.files.push(file);
    if (!path || !existsSync(path)) {
      problems.push(`output ${job.filename}: no file on disk (${path || 'no path'})`);
      continue;
    }
    file.bytes = statSync(path).size;
    if (!file.bytes) problems.push(`output ${job.filename}: empty file`);
    // Saved files under Playwright are GUID-named: the kind comes from the job's file name.
    if (/\.(vtt|srt)$/i.test(job.filename)) {
      const head = readFileSync(path, 'utf8')
        .slice(0, 200)
        .replace(/^\uFEFF/, '');
      if (!/^WEBVTT/.test(head) && !/^\d+\r?\n\d\d:\d\d/.test(head))
        problems.push(
          `output ${job.filename}: not a WebVTT/SRT file (${JSON.stringify(head.slice(0, 40))})`,
        );
      continue;
    }
    if (/\.(jpe?g|png|gif|webp|avif)$/i.test(job.filename)) continue;
    try {
      const p = await probe(path);
      file.duration = Math.round(p.duration * 10) / 10;
      file.streams = p.streams.map((s) =>
        [s.type, s.codec, s.width && `${s.width}×${s.height}`].filter(Boolean).join(' '),
      );
      if (!p.streams.length) problems.push(`output ${job.filename}: no streams`);
      const want = i.durations?.[job.id];
      if (want && Math.abs(p.duration - want) > Math.max(2, want * 0.02))
        problems.push(
          `output ${job.filename}: ${p.duration.toFixed(1)} s, the page said ${want} s`,
        );
      const bad = await decodes(path, p.duration);
      if (bad) problems.push(`output ${job.filename}: ${bad}`);
    } catch (e) {
      problems.push(`output ${job.filename}: ffprobe refused it (${String(e).slice(0, 200)})`);
    }
  }

  // --- 2. extension state ---
  const events = (
    await call<DiagEvent[]>(i.context, i.extensionId, 'library.diagnostics', { limit: 20_000 })
  ).filter((e) => e.at >= i.since);
  const errors = events.filter((e) => e.area === 'error' || e.level === 'error');
  report.log.errors = errors.length;
  for (const e of errors.slice(0, 10)) problems.push(`log: ${e.type} ${e.detail ?? ''}`);
  const reloads = events.filter((e) => e.type === 'tab-reload');
  report.log.reloads = reloads.length;
  if (reloads.length && !i.allowReload) problems.push(`log: ${reloads.length} tab reload(s)`);
  const complete = new Set(
    events
      .filter(
        (e) =>
          e.type === 'chrome-changed' &&
          (e.data as { state?: string } | undefined)?.state === 'complete',
      )
      .map((e) => e.downloadId),
  );
  for (const job of jobs) {
    const saves = events.filter((e) => e.type === 'save' && e.jobId === job.id);
    report.log.saves += saves.length;
    const finished = saves.filter((e) => complete.has(e.downloadId)).length;
    const allowed = 1 + (job.extras?.length ?? 0);
    if (finished > allowed)
      problems.push(`extension: ${job.filename} saved ${finished} files, expected ${allowed}`);
  }
  for (const m of i.media ?? []) {
    const same = sameChoices(m);
    if (same.length)
      problems.push(
        `extension: "${m.title ?? m.id}" offers identical qualities: ${same.join('; ')}`,
      );
  }

  // --- 3. browser state ---
  const items = await i.serviceWorker.evaluate(
    (since) =>
      chrome.downloads.search({ startedAfter: new Date(since).toISOString() }).then((list) =>
        list.map((d) => ({
          id: d.id,
          state: d.state,
          error: d.error,
          file: d.filename,
          byExtension: d.byExtensionId,
          exists: d.exists,
        })),
      ),
    i.since,
  );
  const ids = new Set<number>();
  for (const j of jobs) {
    if (j.downloadId !== undefined) ids.add(j.downloadId);
    for (const x of j.extras ?? []) if (x.downloadId !== undefined) ids.add(x.downloadId);
  }
  const savedIds = new Set(events.filter((e) => e.type === 'save').map((e) => e.downloadId));
  for (const d of items) {
    const ours = ids.has(d.id) || savedIds.has(d.id);
    report.chrome.push({
      id: d.id,
      state: d.state,
      ...(d.error ? { error: d.error } : {}),
      file: d.file,
      ours,
    });
    if (d.state === 'interrupted' && d.error !== 'USER_CANCELED')
      problems.push(`browser: download #${d.id} left interrupted (${d.error}) in Chrome's list`);
    if (d.state === 'complete' && !ids.has(d.id))
      problems.push(`browser: download #${d.id} saved a file no job owns: ${d.file}`);
  }

  mkdirSync(SHOTS_DIR, { recursive: true });
  writeFileSync(join(SHOTS_DIR, `${i.name}-verify.json`), JSON.stringify(report, null, 2));
  return report;
}

/** verify() and fail on any problem, listing them all. */
export async function expectClean(i: VerifyInput): Promise<VerifyReport> {
  const r = await verify(i);
  expect(r.problems, `${i.name}: ${JSON.stringify(r, null, 2).slice(0, 4000)}`).toEqual([]);
  return r;
}
