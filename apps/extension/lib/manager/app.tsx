// The live Downloads page (plan 013): jobs and diagnostics polled while open.
import type { DiagEvent, Job } from '@downloader-extension/core';
import { useEffect, useState } from 'react';
import { openFile, showFile } from '../files.ts';
import { callCapability } from '../messages.ts';
import { applyTheme } from '../settings.ts';
import { type ManagerActions, ManagerView } from './view.tsx';

async function data<T>(name: Parameters<typeof callCapability>[0], input?: unknown): Promise<T> {
  const r = await callCapability<T>(name, input);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

function saveJson(report: unknown): void {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `downloader-extension-diagnostics-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export function ManagerApp() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [events, setEvents] = useState<DiagEvent[]>([]);
  const [error, setError] = useState<string>();
  useEffect(() => {
    void applyTheme();
  }, []);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const [j, e] = await Promise.all([
          data<Job[]>('downloads.list'),
          data<DiagEvent[]>('library.diagnostics', { limit: 500 }),
        ]);
        if (alive) {
          setJobs(j);
          setEvents(e);
        }
      } catch (e) {
        if (alive) setError(String(e));
      } finally {
        if (alive) timer = setTimeout(load, 700);
      }
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);
  const run = (p: Promise<unknown>) => p.catch((e) => setError(String(e).replace(/^Error: /, '')));
  const actions: ManagerActions = {
    control: (row, op) => {
      if (op === 'show' || op === 'open') {
        if (row.downloadId !== undefined)
          void run((op === 'open' ? openFile : showFile)(row.downloadId));
        return;
      }
      if (op === 'remove') return void run(data('library.remove', { jobId: row.id }));
      void run(data(`downloads.${op}`, { jobId: row.id }));
    },
    openPage: (url) => void browser.tabs.create({ url }),
    exportDiagnostics: (shown) =>
      void run(
        (async () => {
          // The whole log plus the facts a bug report needs: build, browser, settings, jobs.
          const [all, settings, info, list] = await Promise.all([
            data<DiagEvent[]>('library.diagnostics', { limit: 200_000 }).catch(() => shown),
            data<unknown>('settings.get'),
            data<unknown>('system.info'),
            data<Job[]>('downloads.list'),
          ]);
          const report = {
            exportedAt: new Date().toISOString(),
            build: info,
            userAgent: navigator.userAgent,
            settings,
            jobs: list.map(({ headers: _, ...j }) => j),
            events: all,
          };
          saveJson(report);
        })(),
      ),
  };
  return (
    <>
      <ManagerView
        state={{ appName: browser.runtime.getManifest().name, jobs, events }}
        actions={actions}
      />
      {error && (
        <div
          role="alert"
          className="fixed right-4 bottom-4 flex max-w-md items-start gap-2 rounded-md border border-destructive/40 bg-destructive-soft px-3 py-2 text-[12px] text-destructive-soft-foreground shadow-lg"
        >
          <span className="flex-1">{error}</span>
          <button type="button" className="font-semibold" onClick={() => setError(undefined)}>
            OK
          </button>
        </div>
      )}
    </>
  );
}
