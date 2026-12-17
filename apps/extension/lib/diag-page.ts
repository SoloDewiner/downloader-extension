// Uncaught errors of an extension UI page → the worker's diagnostics log (plan 068). Pages send
// a message instead of writing IndexedDB themselves, so the popup never bundles the database.
import type { DiagEvent } from '@downloader-extension/core/event';

export interface DiagMessage {
  vgDiag: Omit<DiagEvent, 'at'>;
}

export function isDiagMessage(m: unknown): m is DiagMessage {
  return !!m && typeof m === 'object' && 'vgDiag' in m;
}

export function logErrors(where: string): void {
  const send = (message: string, stack?: string) => {
    const vgDiag: DiagMessage['vgDiag'] = {
      area: 'error',
      level: 'error',
      type: 'error',
      detail: `${where}: ${message}`,
    };
    if (stack) vgDiag.data = { stack };
    try {
      void chrome.runtime.sendMessage({ vgDiag } satisfies DiagMessage).catch(() => {});
    } catch {}
  };
  addEventListener('error', (ev) =>
    send(ev.error?.message ?? ev.message ?? 'error', ev.error?.stack),
  );
  addEventListener('unhandledrejection', (ev) => {
    const r = ev.reason as Error | undefined;
    send(r?.message ?? String(r), r?.stack);
  });
}
