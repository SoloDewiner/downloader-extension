// The parallel ranged downloader (owner: one of two direct methods), running in the offscreen
// document so it outlives service-worker restarts. Splits the file into ranges, fetches them
// with N connections through net.ts (per-host cap, retries),
// writes each part to the job's spool on disk (plan 024), assembles a disk-backed Blob in
// order, and hands its URL back. Progress goes straight to IndexedDB.
import { type ByteRangePart, type Job, planParts } from '@downloader-extension/core';
import { patchJob } from './db.ts';
import type { FromOffscreen } from './messages.ts';
import { type FetchOptions, fetchBytes } from './net.ts';
import { clearSpool, spoolOf } from './spool.ts';

interface Running {
  ctrl: AbortController;
  blobs: Map<number, Blob>;
}

const running = new Map<string, Running>();
/** Parts kept across a pause, so resume fetches only what is missing. */
const kept = new Map<string, Map<number, Blob>>();
const send = (m: FromOffscreen) => browser.runtime.sendMessage(m).catch(() => {});

/** Total size and whether the server honours ranges (one 1-byte request). */
async function measure(
  url: string,
  signal: AbortSignal,
): Promise<{ total?: number; ranged: boolean }> {
  const res = await fetch(url, { headers: { Range: 'bytes=0-0' }, credentials: 'include', signal });
  void res.body?.cancel();
  if (res.status === 206) {
    const total = Number(/\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1]);
    return total ? { total, ranged: true } : { ranged: false };
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length'));
  return len ? { total: len, ranged: false } : { ranged: false };
}

export async function startParallel(
  job: Job,
  opts: { connections: number; perHost: number; retries: number },
): Promise<void> {
  if (running.has(job.id)) return;
  const ctrl = new AbortController();
  const blobs = kept.get(job.id) ?? new Map<number, Blob>();
  kept.delete(job.id);
  running.set(job.id, { ctrl, blobs });
  const spool = spoolOf(job.id);
  let done = 0;
  let lastBytes = 0;
  let lastAt = Date.now();
  let speed = 0;
  let parts: ByteRangePart[] = job.parts ?? [];

  const report = async (final = false) => {
    const now = Date.now();
    if (!final && now - lastAt < 500) return;
    const dt = (now - lastAt) / 1000;
    if (dt > 0) speed = Math.round(0.7 * speed + 0.3 * ((done - lastBytes) / dt));
    lastAt = now;
    lastBytes = done;
    const bytes: Job['bytes'] = { done };
    if (job.bytes.total !== undefined) bytes.total = job.bytes.total;
    await patchJob(job.id, { bytes, speed, parts });
  };

  /** Fetches one range (or the whole file when `part` is undefined) with retries. */
  const fetchRange = (part: ByteRangePart | undefined): Promise<Blob> => {
    const o: FetchOptions = {
      signal: ctrl.signal,
      perHost: opts.perHost,
      retries: opts.retries,
      onBytes: (n) => {
        done += n;
        void report();
      },
    };
    if (part) o.range = { start: part.start, end: part.end };
    return fetchBytes(job.url, o);
  };

  try {
    if (!parts.length) {
      const m = await measure(job.url, ctrl.signal);
      if (m.total !== undefined) job.bytes.total = m.total;
      parts = m.ranged && m.total ? planParts(m.total, opts.connections) : [];
    }
    let blob: Blob;
    if (!parts.length) {
      // No ranges: one stream, written straight to disk as it arrives.
      let out = await spool.output('whole');
      const o: FetchOptions = {
        signal: ctrl.signal,
        perHost: opts.perHost,
        retries: opts.retries,
        onBytes: (n) => {
          done += n;
          void report();
        },
        sink: {
          write: (chunk) => out.stream.write(chunk as BufferSource),
          reset: async () => {
            await out.stream.abort().catch(() => {});
            out = await spool.output('whole');
          },
        },
      };
      await fetchBytes(job.url, o);
      await out.stream.close();
      blob = await out.file();
    } else {
      for (const [i, p] of parts.entries()) if (p.done && blobs.has(i)) done += p.end - p.start + 1;
      const queue = parts.map((p, i) => ({ p, i })).filter(({ p, i }) => !(p.done && blobs.has(i)));
      const worker = async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          blobs.set(next.i, await spool.persist(await fetchRange(next.p)));
          next.p.done = true;
        }
      };
      await Promise.all(Array.from({ length: Math.min(opts.connections, queue.length) }, worker));
      blob = new Blob(
        parts.map((_, i) => blobs.get(i) as Blob),
        { type: 'application/octet-stream' },
      );
    }
    await report(true);
    running.delete(job.id);
    await send({ engine: 'assembled', jobId: job.id, url: URL.createObjectURL(blob) });
  } catch (e) {
    running.delete(job.id);
    if (ctrl.signal.aborted) {
      // Paused or canceled: the worker decides; keep finished parts for a resume.
      if (ctrl.signal.reason === 'pause') {
        kept.set(job.id, blobs);
        await patchJob(job.id, {
          parts,
          bytes: { done, ...(job.bytes.total ? { total: job.bytes.total } : {}) },
        });
      } else await clearSpool(job.id);
      return;
    }
    await clearSpool(job.id);
    await send({ engine: 'failed', jobId: job.id, error: String((e as Error).message ?? e) });
  }
}

export function stopParallel(jobId: string, reason: 'pause' | 'cancel' | 'finish'): void {
  if (reason === 'finish') return;
  const r = running.get(jobId);
  r?.ctrl.abort(reason);
  if (reason === 'cancel') {
    kept.delete(jobId);
    if (!r) void clearSpool(jobId);
  }
}

export function runningJobs(): string[] {
  return [...running.keys()];
}
