import { type CapabilityId, capabilities, sniff } from '@downloader-extension/core';
import { initBadge, showCount } from '../lib/detect/badge.ts';
import { startEvents } from '../lib/detect/events.ts';
import { logDetection } from '../lib/detect/log.ts';
import { firstBytes, startSniffer } from '../lib/detect/sniffer.ts';
import { onChange, refreshAll, registryFor } from '../lib/detect/store.ts';
import { handleDev, isDevMessage } from '../lib/dev-bridge.ts';
import { diag, logErrors } from '../lib/diag.ts';
import { isDiagMessage } from '../lib/diag-page.ts';
import { db } from '../lib/engine/db.ts';
import { closeLink, openLink } from '../lib/engine/links.ts';
import {
  cancelDownload,
  captureDownload,
  captureTab,
  diagnostics,
  listDownloads,
  pauseDownload,
  recordDownload,
  removeDownload,
  resumeDownload,
  retryDownload,
  startDownload,
  startEngine,
  stopDownload,
} from '../lib/engine/queue.ts';
import { CHANNEL } from '../lib/env.ts';
import type { CapabilityRequest, CapabilityResponse } from '../lib/messages.ts';
import { openPlayer, openSpec, playerWindowClosed, reconcilePlayers } from '../lib/player/open.ts';
import { readRecent } from '../lib/player/store.ts';
import { getSettings, resetSettings, updateSettings } from '../lib/settings.ts';

function jobIdOf(input: unknown): string {
  const id = (input as { jobId?: unknown } | undefined)?.jobId;
  if (typeof id !== 'string') throw new Error('jobId required');
  return id;
}

async function tabOf(input: unknown): Promise<number> {
  const tabId = (input as { tabId?: unknown } | undefined)?.tabId;
  if (typeof tabId === 'number') return tabId;
  const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id === undefined) throw new Error('no active tab');
  return tab.id;
}

type Handler = (input: unknown) => unknown | Promise<unknown>;

/**
 * Plan 069: one click, one job. The popup learns of a new job on its next poll, so a second
 * click (or a double-click, or the page button pressed too) inside that window asked for the
 * same download again and Chrome saved two files. An identical start within a few seconds
 * gets the job already made while that one is still under way (a finished one may be wanted
 * again: a second copy, another speed limit).
 */
const recentStarts = new Map<string, { at: number; job: Promise<unknown> }>();
const SAME_START_MS = 5000;

function once(kind: string, start: (input: unknown) => Promise<unknown>): Handler {
  return async (input) => {
    const tabId = await tabOf(input);
    const key = `${kind}:${tabId}:${JSON.stringify(input, Object.keys((input as object) ?? {}).sort())}`;
    const now = Date.now();
    for (const [k, v] of recentStarts) if (now - v.at > SAME_START_MS) recentStarts.delete(k);
    const prior = recentStarts.get(key);
    if (prior) {
      const made = (await prior.job.catch(() => undefined)) as { id?: string } | undefined;
      const job = made?.id ? await db.jobs.get(made.id) : undefined;
      if (job && ['queued', 'running', 'paused'].includes(job.state)) {
        diag({
          area: 'popup',
          level: 'warn',
          type: 'action',
          tabId,
          jobId: job.id,
          detail: `${kind}: the same download asked again within ${SAME_START_MS / 1000} s — the first one is kept`,
        });
        return job;
      }
    }
    const job = start(input);
    recentStarts.set(key, { at: now, job });
    job.catch(() => recentStarts.delete(key));
    return job;
  };
}

// Every registry capability must have a handler — a missing key is a type error.
const handlers: Record<CapabilityId, Handler> = {
  'system.info': () => {
    const m = browser.runtime.getManifest();
    return {
      name: m.name,
      version: m.version,
      versionName: m.version_name ?? m.version,
      channel: CHANNEL,
    };
  },
  'system.openPopup': async () => {
    await browser.action.openPopup();
    return { opened: true };
  },
  'detection.listMedia': async (input) => (await registryFor(await tabOf(input))).list(),
  'detection.openLink': async (input) => {
    const url = (input as { url?: unknown } | undefined)?.url;
    if (typeof url !== 'string') throw new Error('url required');
    return openLink(url);
  },
  'detection.closeLink': async (input) => closeLink(await tabOf(input)),
  'detection.pageInfo': async (input) => (await registryFor(await tabOf(input))).page,
  'downloads.start': once('downloads.start', async (input) => {
    const i = input as { mediaId?: unknown };
    if (typeof i?.mediaId !== 'string') throw new Error('mediaId required');
    return startDownload(await tabOf(input), input as Parameters<typeof startDownload>[1]);
  }),
  'downloads.list': () => listDownloads(),
  'settings.get': () => getSettings(),
  'settings.update': (input) => updateSettings(input),
  'settings.reset': () => resetSettings(),
  'library.remove': (input) => removeDownload(jobIdOf(input)),
  'library.diagnostics': (input) =>
    diagnostics(Number((input as { limit?: unknown } | undefined)?.limit ?? 500)),
  'downloads.pause': (input) => pauseDownload(jobIdOf(input)),
  'downloads.resume': (input) => resumeDownload(jobIdOf(input)),
  'downloads.cancel': (input) => cancelDownload(jobIdOf(input)),
  'downloads.retry': (input) => retryDownload(jobIdOf(input)),
  'downloads.record': once('downloads.record', async (input) => {
    const i = input as { mediaId?: unknown };
    if (typeof i?.mediaId !== 'string') throw new Error('mediaId required');
    return recordDownload(await tabOf(input), input as Parameters<typeof recordDownload>[1]);
  }),
  'downloads.stop': (input) => stopDownload(jobIdOf(input)),
  'downloads.captureTab': async (input) => {
    const i = input as { streamId?: unknown; title?: unknown };
    if (typeof i?.streamId !== 'string')
      throw new Error('streamId required (from chrome.tabCapture.getMediaStreamId)');
    return captureTab(
      await tabOf(input),
      i.streamId,
      typeof i.title === 'string' ? i.title : undefined,
    );
  },
  'downloads.capture': once('downloads.capture', async (input) => {
    const i = input as { mediaId?: unknown };
    if (typeof i?.mediaId !== 'string') throw new Error('mediaId required');
    return captureDownload(await tabOf(input), input as Parameters<typeof captureDownload>[1]);
  }),
  'detection.rescan': async (input) => {
    const tabId = await tabOf(input);
    // Every frame of the tab hears it; a tab with no content script (chrome://, the store) has
    // nobody to answer, which is not an error.
    await browser.tabs.sendMessage(tabId, { vgRescan: true }).catch(() => {});
    await new Promise((r) => setTimeout(r, 600));
    return { media: (await registryFor(tabId)).list().length };
  },
  'playback.open': async (input) => {
    const i = input as { mediaId?: unknown; renditionId?: unknown };
    if (typeof i?.mediaId !== 'string') throw new Error('mediaId required');
    return openPlayer({
      tabId: await tabOf(input),
      mediaId: i.mediaId,
      ...(typeof i.renditionId === 'string' ? { renditionId: i.renditionId } : {}),
    });
  },
  'playback.reopen': async (input) => {
    const id = (input as { id?: unknown } | undefined)?.id;
    if (typeof id !== 'string') throw new Error('id required');
    const spec = (await readRecent()).find((r) => r.id === id)?.spec;
    if (!spec) throw new Error(`nothing recent with id ${id}`);
    return openSpec(spec);
  },
  'detection.probe': async (input) => {
    const sourceId = (input as { sourceId?: unknown } | undefined)?.sourceId;
    if (typeof sourceId !== 'string') throw new Error('sourceId required');
    const found = (await registryFor(await tabOf(input))).source(sourceId);
    if (!found) throw new Error(`no source ${sourceId}`);
    return { sniffed: sniff(await firstBytes(found.source.url, found.source.headers)) };
  },
};

const KIND = new Map<string, string>(capabilities.map((c) => [c.id, c.kind]));

/** Every capability call is logged (plan 068): acts as `action`, reads as traces. */
function logCall(
  msg: CapabilityRequest,
  sender: Browser.runtime.MessageSender,
  ms: number,
  error?: string,
  result?: unknown,
): void {
  const act = KIND.get(msg.capability) === 'act';
  const input = msg.input as Record<string, unknown> | undefined;
  const data: Record<string, unknown> = { capability: msg.capability, ms };
  if (input !== undefined) data.input = input;
  if (sender.url) data.from = sender.url.replace(/^chrome-extension:\/\/[^/]+/, '');
  const job = result as { id?: string; method?: string; state?: string } | undefined;
  if (act && job?.id && typeof job.state === 'string')
    data.job = { id: job.id, method: job.method, state: job.state };
  const e: Parameters<typeof diag>[0] = {
    area: 'popup',
    level: error ? 'warn' : act ? 'info' : 'trace',
    type: 'action',
    detail: error ? `${msg.capability} failed: ${error}` : msg.capability,
    data,
  };
  if (typeof input?.tabId === 'number') e.tabId = input.tabId;
  if (typeof input?.mediaId === 'string') e.mediaId = input.mediaId;
  if (typeof input?.jobId === 'string') e.jobId = input.jobId;
  else if (job?.id) e.jobId = job.id;
  diag(e);
}

export default defineBackground(() => {
  logErrors('worker');
  diag({
    area: 'system',
    level: 'info',
    type: 'worker-start',
    detail: `${browser.runtime.getManifest().version_name ?? ''} worker started`,
  });
  // Listeners register synchronously at startup so a woken worker still receives the event.
  startSniffer();
  startEvents();
  startEngine();
  onChange((tabId, registry) => void showCount(tabId, registry));
  onChange((tabId, registry) => logDetection(tabId, registry));
  // Filters live in settings: a change recounts every badge (plan 057).
  browser.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && c.settings) void refreshAll();
  });
  void initBadge();
  // A closed player window gives back its header rule (plan 125); a window that closed while
  // this worker was asleep is caught by the reconcile.
  browser.windows.onRemoved.addListener((id) => void playerWindowClosed(id));
  void reconcilePlayers();

  // Errors from the extension's own pages (popup, Downloads, Settings).
  browser.runtime.onMessage.addListener((msg: unknown, sender) => {
    if (!isDiagMessage(msg) || sender.id !== browser.runtime.id) return undefined;
    // Uncaught errors say area/type 'error'; the offscreen engine also sends notes (plan 089).
    diag({ area: 'error', ...msg.vgDiag });
    return undefined;
  });
  /** One capability call, logged — the popup's path and the Dev page bridge's (plan 087). */
  const run = (
    msg: CapabilityRequest,
    sender: Browser.runtime.MessageSender,
  ): Promise<CapabilityResponse> => {
    const handler = handlers[msg.capability];
    if (!handler) return Promise.resolve({ ok: false, error: `no capability ${msg.capability}` });
    const t0 = Date.now();
    return Promise.resolve()
      .then(() => handler(msg.input))
      .then(
        (data) => {
          logCall(msg, sender, Date.now() - t0, undefined, data);
          return { ok: true, data } satisfies CapabilityResponse;
        },
        (e: unknown) => {
          logCall(msg, sender, Date.now() - t0, String(e));
          return { ok: false, error: String(e) } satisfies CapabilityResponse;
        },
      );
  };
  browser.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    if (CHANNEL === 'dev' && isDevMessage(msg)) {
      const answer = handleDev(msg, sender, (capability, input) =>
        run({ capability, input }, sender),
      );
      if (!answer) return false;
      void answer.then(sendResponse);
      return true;
    }
    const req = msg as CapabilityRequest | undefined;
    if (!req?.capability || !handlers[req.capability]) return false;
    void run(req, sender).then(sendResponse);
    return true;
  });
});
