// Dev-only page bridge (plan 087): lets an agent driving the owner's Chrome through Claude in
// Chrome — which cannot open extension pages — call the same capabilities the popup calls,
// from the page itself. Absent from release builds: every entry point checks CHANNEL, a
// compile-time constant, so the bundler drops the code.
//
// Page:   window.postMessage({ __dlext_dev__: { id, capability, input } }, '*')
// Reply:  window message { __dlext_dev_reply__: { id, ok, data | error } }
// `dev.reload` reloads the extension; `dev.cards` answers what the popup would list for the tab
// (cards after the filters, and what the filters hide — plan 096); every other name is a registry capability, run for the
// tab the page is in.

import type { CapabilityId, Job, Media, PageInfo, Settings } from '@downloader-extension/core';
import { cardsFor, filterMedia, rulesFrom } from '@downloader-extension/core/view';
import { extensionAlive, sendSafe } from './alive.ts';
import { CHANNEL } from './env.ts';
import type { CapabilityResponse } from './messages.ts';

export const DEV_TAG = '__dlext_dev__';
export const DEV_REPLY_TAG = '__dlext_dev_reply__';

export interface DevCall {
  id: string;
  capability: CapabilityId | 'dev.reload' | 'dev.cards';
  input?: Record<string, unknown>;
}

/** Content script → worker envelope. */
export interface DevMessage {
  vgDev: Omit<DevCall, 'id'>;
}

export const isDevMessage = (m: unknown): m is DevMessage =>
  typeof m === 'object' && m !== null && 'vgDev' in m;

/** Top frame only: relay page calls to the worker and post the answer back. */
export function startDevBridge(): void {
  if (CHANNEL !== 'dev' || window !== window.top) return;
  window.addEventListener('message', (m) => {
    if (m.source !== window) return;
    const call = (m.data as Record<string, unknown> | null)?.[DEV_TAG] as DevCall | undefined;
    if (!call || typeof call.id !== 'string' || typeof call.capability !== 'string') return;
    if (!extensionAlive()) return; // a reloaded copy stays silent
    const reply = (r: CapabilityResponse) =>
      window.postMessage({ [DEV_REPLY_TAG]: { id: call.id, ...r } }, '*');
    const msg: DevMessage = { vgDev: { capability: call.capability, input: call.input } };
    sendSafe<CapabilityResponse | undefined>(msg).then(
      (r) => reply(r ?? { ok: false, error: 'no answer' }),
      (e: unknown) => reply({ ok: false, error: String(e) }),
    );
  });
}

/**
 * Worker side: `run` is the popup's own capability dispatcher, so the bridge never keeps a
 * second copy of any handler. The tab is the sender's, never one the page names.
 */
export function handleDev(
  msg: DevMessage,
  sender: Browser.runtime.MessageSender,
  run: (capability: CapabilityId, input: unknown) => Promise<CapabilityResponse>,
): Promise<CapabilityResponse> | undefined {
  if (CHANNEL !== 'dev' || sender.id !== browser.runtime.id || sender.tab?.id === undefined)
    return undefined;
  const { capability, input } = msg.vgDev;
  if (capability === 'dev.reload') {
    setTimeout(() => browser.runtime.reload(), 100);
    return Promise.resolve({ ok: true, data: { reloading: true } });
  }
  if (capability === 'dev.cards') return devCards(run, sender.tab.id, sender.tab.url);
  return run(capability, { ...(input ?? {}), tabId: sender.tab.id });
}

/** The popup's own view model for a tab, from the same capabilities and the same functions. */
async function devCards(
  run: (capability: CapabilityId, input: unknown) => Promise<CapabilityResponse>,
  tabId: number,
  url?: string,
): Promise<CapabilityResponse> {
  const get = async <T>(capability: CapabilityId, input: unknown = {}): Promise<T> => {
    const r = await run(capability, input);
    if (!r.ok) throw new Error(r.error);
    return r.data as T;
  };
  try {
    const [medias, page, settings, jobs] = await Promise.all([
      get<Media[]>('detection.listMedia', { tabId }),
      get<PageInfo>('detection.pageInfo', { tabId }),
      get<Settings>('settings.get'),
      get<Job[]>('downloads.list'),
    ]);
    let host: string | undefined;
    try {
      host = url ? new URL(url).hostname.replace(/^www\./, '') : undefined;
    } catch {}
    const { shown, hidden } = filterMedia(medias, rulesFrom(settings, host));
    return {
      ok: true,
      data: {
        cards: cardsFor(shown, jobs, page.title, tabId),
        hidden: hidden.map((h) => ({ id: h.media.id, title: h.media.title, reason: h.reason })),
      },
    };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
