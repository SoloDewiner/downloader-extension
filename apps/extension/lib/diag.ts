// The diagnostics log (plan 068): one writer for every extension context — service worker,
// offscreen document, extension pages — all sharing the extension's IndexedDB (Dexie, `events`).
// Never throws and never awaits on the caller's path: logging must not slow or break the thing
// it watches. Off → nothing written; `trace` rows only with the verbose log on.
import type { DiagEvent } from '@downloader-extension/core/event';
import { clip, siteOf } from '@downloader-extension/core/event';
import { db } from './engine/db.ts';

interface LogSettings {
  enabled: boolean;
  traces: boolean;
  maxEvents: number;
}

let cached: Promise<LogSettings> | null = null;

function logSettings(): Promise<LogSettings> {
  cached ??= (async () => {
    try {
      const got = (await chrome.storage?.local?.get('settings'))?.settings as
        | { diagnostics?: Partial<LogSettings> }
        | undefined;
      const d = got?.diagnostics ?? {};
      return {
        enabled: d.enabled !== false,
        traces: d.traces === true,
        maxEvents: typeof d.maxEvents === 'number' ? d.maxEvents : 20_000,
      };
    } catch {
      return { enabled: true, traces: false, maxEvents: 20_000 };
    }
  })();
  return cached;
}

try {
  chrome.storage?.onChanged?.addListener((c, area) => {
    if (area === 'local' && c.settings) cached = null;
  });
} catch {}

let writes = 0;

async function trim(max: number): Promise<void> {
  const n = await db.events.count();
  if (n <= max) return;
  const old = await db.events
    .orderBy('id')
    .limit(n - max)
    .primaryKeys();
  await db.events.bulkDelete(old);
}

/** Writes one event (fire and forget). `at` defaults to now; `site` from `url` when given. */
export function diag(e: Omit<DiagEvent, 'at'> & { at?: number; url?: string }): void {
  void (async () => {
    try {
      const s = await logSettings();
      if (!s.enabled || (e.level === 'trace' && !s.traces && e.area !== 'player')) return;
      const { url, ...rest } = e;
      const row: DiagEvent = { at: Date.now(), ...rest };
      if (!row.site) {
        const site = siteOf(url);
        if (site) row.site = site;
      }
      if (row.data) row.data = clip(row.data) as Record<string, unknown>;
      if (row.detail && row.detail.length > 2000) row.detail = `${row.detail.slice(0, 2000)}…`;
      await db.events.add(row);
      if (++writes % 100 === 1) await trim(s.maxEvents);
    } catch {}
  })();
}

/** Uncaught errors and rejected promises of this context → `error` rows. */
export function logErrors(where: string): void {
  const write = (message: string, stack?: string) =>
    diag({
      area: 'error',
      level: 'error',
      type: 'error',
      detail: `${where}: ${message}`,
      ...(stack ? { data: { stack } } : {}),
    });
  try {
    self.addEventListener('error', (ev) => {
      const err = (ev as ErrorEvent).error as Error | undefined;
      write(err?.message ?? (ev as ErrorEvent).message ?? 'error', err?.stack);
    });
    self.addEventListener('unhandledrejection', (ev) => {
      const r = (ev as PromiseRejectionEvent).reason as Error | undefined;
      write(r?.message ?? String(r), r?.stack);
    });
  } catch {}
}
