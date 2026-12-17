// Our own HTTP layer for the offscreen engines (parallel files, segments): per-host connection
// slots shared by every job, retries with backoff that honour Retry-After, cookies included.
// Referer/Origin are replayed by the job's DNR rule (dnr.ts), not here.
import { backoff } from '@downloader-extension/core';

const hostSlots = new Map<string, number>();
const waiters = new Map<string, (() => void)[]>();

async function acquire(host: string, cap: number, signal: AbortSignal): Promise<void> {
  while ((hostSlots.get(host) ?? 0) >= cap) {
    if (signal.aborted) throw signal.reason;
    await new Promise<void>((r) => waiters.set(host, [...(waiters.get(host) ?? []), r]));
  }
  hostSlots.set(host, (hostSlots.get(host) ?? 0) + 1);
}

function release(host: string): void {
  hostSlots.set(host, Math.max(0, (hostSlots.get(host) ?? 1) - 1));
  waiters.get(host)?.shift()?.();
}

export const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(signal.reason);
      },
      { once: true },
    );
  });

// One bucket for every job (plan 044): bytes may pass at `limit` per second, with at most one
// second saved up, so a quiet moment doesn't turn into a burst.
let limit = 0;
let allowance = 0;
let last = 0;

/** Bytes per second for everything this layer fetches; 0 = no limit. Takes effect at once. */
export function setSpeedLimit(bytesPerSecond: number): void {
  limit = Math.max(0, bytesPerSecond);
  allowance = 0;
  last = performance.now();
}

async function throttle(n: number, signal: AbortSignal): Promise<void> {
  for (;;) {
    if (!limit) return;
    const now = performance.now();
    allowance = Math.min(limit, allowance + ((now - last) / 1000) * limit);
    last = now;
    // A chunk bigger than a full bucket passes on a full bucket and leaves it in debt.
    if (allowance >= n || allowance >= limit) {
      allowance -= n;
      return;
    }
    await sleep(Math.min(250, ((Math.min(n, limit) - allowance) / limit) * 1000), signal);
  }
}

export interface FetchOptions {
  signal: AbortSignal;
  perHost: number;
  retries: number;
  /** Inclusive byte range. */
  range?: { start: number; end: number };
  /** Bytes as they arrive; called with a negative count when a failed attempt is rolled back. */
  onBytes?: (n: number) => void;
  /**
   * Streams the body here instead of collecting it (the result is then an empty Blob);
   * `reset` runs before a retry so the sink starts over.
   */
  sink?: { write: (chunk: Uint8Array) => Promise<void>; reset: () => Promise<void> };
}

/**
 * A request that has moved no byte for this long is treated as dead (owner 2026-11-24, plan 180).
 * A link that drops silently leaves the socket open and the read parked for ever, so the retry
 * loop never ran and a job sat at 0 %; aborting it makes the failure visible and the retry real.
 */
export const STALL_MS = 15_000;

/** Nothing can arrive while the machine is offline: wait for the link instead of spending a try. */
const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

function waitOnline(signal: AbortSignal): Promise<void> {
  if (!offline()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const online = () => {
      signal.removeEventListener('abort', gone);
      resolve();
    };
    const gone = () => {
      globalThis.removeEventListener('online', online);
      reject(signal.reason);
    };
    globalThis.addEventListener('online', online, { once: true });
    signal.addEventListener('abort', gone, { once: true });
  });
}

/** Fetches a URL (or one range of it) with retries; resolves to the whole body. */
export async function fetchBytes(url: string, o: FetchOptions): Promise<Blob> {
  const host = new URL(url).host;
  for (let attempt = 1; ; attempt++) {
    await acquire(host, o.perHost, o.signal);
    let got = 0;
    // Our own controller, so a stall aborts this one request without touching the job's signal.
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => ctl.abort(new DOMException(`no bytes for ${STALL_MS} ms`, 'TimeoutError')),
        STALL_MS,
      );
    };
    const onAbort = () => ctl.abort(o.signal.reason);
    o.signal.addEventListener('abort', onAbort, { once: true });
    arm();
    try {
      const res = await fetch(url, {
        credentials: 'include',
        signal: ctl.signal,
        headers: o.range ? { Range: `bytes=${o.range.start}-${o.range.end}` } : {},
      });
      if (res.status === 429 || res.status === 503) {
        const after = Number(res.headers.get('retry-after'));
        throw Object.assign(new Error(`HTTP ${res.status}`), {
          retryAfter: after ? after * 1000 : 0,
        });
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const reader = res.body?.getReader();
      if (!reader) throw new Error('no body');
      const chunks: Uint8Array[] = [];
      for (;;) {
        arm(); // no byte within STALL_MS aborts this read: a dead link must not park here
        const { value, done } = await reader.read();
        if (done) break;
        if (o.sink) await o.sink.write(value);
        else chunks.push(value);
        got += value.byteLength;
        o.onBytes?.(value.byteLength);
        await throttle(value.byteLength, o.signal);
      }
      if (o.range) {
        const want = o.range.end - o.range.start + 1;
        // A server that ignores Range sends the whole file with 200: cut our range out of it.
        if (res.status === 200 && got > want) {
          o.onBytes?.(want - got);
          return new Blob(chunks as BlobPart[]).slice(o.range.start, o.range.end + 1);
        }
        if (got !== want) throw new Error(`short read ${got}/${want}`);
      }
      return new Blob(chunks as BlobPart[]);
    } catch (e) {
      if (got) o.onBytes?.(-got);
      if (o.signal.aborted) throw e;
      // Owner 2026-11-24 (plan 180): a link that is down is a wait, not a failure — the job holds
      // its place and carries on by itself the moment the connection is back, without spending a
      // retry on every idle try.
      if (offline()) {
        await o.sink?.reset();
        await waitOnline(o.signal);
        attempt--;
        continue;
      }
      if (attempt > o.retries) throw e;
      await o.sink?.reset();
      await sleep((e as { retryAfter?: number }).retryAfter || backoff(attempt), o.signal);
    } finally {
      clearTimeout(timer);
      o.signal.removeEventListener('abort', onAbort);
      release(host);
    }
  }
}
