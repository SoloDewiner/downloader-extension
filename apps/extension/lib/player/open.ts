// The extension's own player window (plan 125). The worker resolves the Media into a
// self-contained PlaySpec, keeps it in session storage, and opens one window on it — so the
// player needs nothing from the tab and keeps playing when that tab is closed.
import { type Media, type PlaySpec, specFor } from '@downloader-extension/core';
import { registryFor } from '../detect/store.ts';
import { diag } from '../diag.ts';
import { addPlayerHeaderRule, removeHeaderRule } from '../engine/dnr.ts';
import { MIN_SIZE, specKey, WINDOW_KEY } from './store.ts';

/**
 * Windows we opened and the header rule each one owns. Kept in session storage, not in a
 * variable: the worker idles out, and a rule that nobody remembers can never be removed.
 */
const OPEN_KEY = 'player:open';
type OpenWindow = { key: string; ruleIds?: number[] };

async function openWindows(): Promise<Record<string, OpenWindow>> {
  const got = await browser.storage.session.get(OPEN_KEY);
  return (got[OPEN_KEY] as Record<string, OpenWindow> | undefined) ?? {};
}

const saveOpenWindows = (v: Record<string, OpenWindow>) =>
  browser.storage.session.set({ [OPEN_KEY]: v });

interface Start {
  tabId: number;
  mediaId: string;
  renditionId?: string;
}

async function lastSize(): Promise<{ width: number; height: number }> {
  const got = await browser.storage.local.get(WINDOW_KEY);
  const w = got[WINDOW_KEY] as { width?: number; height?: number } | undefined;
  // Wide enough for a film, small enough to sit beside the page it came from.
  return {
    width: Math.max(MIN_SIZE.width, w?.width ?? 960),
    height: Math.max(MIN_SIZE.height, w?.height ?? 600),
  };
}

/** Opens (or raises) the player window for one detected video. */
export async function openPlayer(input: Start): Promise<PlaySpec> {
  const registry = await registryFor(input.tabId);
  const media: Media | undefined = registry.get(input.mediaId);
  if (!media) throw new Error(`no media ${input.mediaId} in tab ${input.tabId}`);
  const spec = { ...specFor(media, input.renditionId), tabId: input.tabId };
  // Owner 2026-11-16 (plan 170): the recent list read "Video" for every film. A media with no
  // name of its own takes the tab's title (the page the film was found on), else its host.
  if (!spec.title || spec.title === 'Video') {
    const tab = await browser.tabs.get(input.tabId).catch(() => undefined);
    const page = tab?.title?.trim();
    if (page) spec.title = page;
    else if (spec.url) {
      try {
        spec.title = new URL(spec.url).hostname;
      } catch {}
    }
  }
  return openSpec(spec);
}

/** Opens (or raises) the window for a resolved spec; also used to replay a recent one. */
export async function openSpec(spec: PlaySpec): Promise<PlaySpec> {
  const media = { id: spec.id, kind: spec.kind };
  const key = specKey(spec.id);
  await browser.storage.session.set({ [key]: spec });
  // Already showing this video: bring that window forward instead of a second one.
  const showing = await openWindows();
  for (const [id, o] of Object.entries(showing)) {
    if (o.key !== key) continue;
    try {
      await browser.windows.update(Number(id), { focused: true });
      return spec;
    } catch {
      await Promise.all((o.ruleIds ?? []).map((r) => removeHeaderRule(r)));
      delete showing[id];
    }
  }
  // A CDN that checks Origin refuses an extension page without it, and the page's own Origin
  // is its Referer's (plan 128: an anime site answered 403 with only a Referer).
  if (!spec.headers.origin && spec.headers.referer) {
    try {
      spec.headers.origin = new URL(spec.headers.referer).origin;
    } catch {}
  }
  const hosts = [spec.url, spec.headers.referer].flatMap((u) => {
    try {
      return u ? [new URL(u).hostname] : [];
    } catch {
      return [];
    }
  });
  const ruleIds = await addPlayerHeaderRule(spec.headers, hosts);
  const { width, height } = await lastSize();
  const win: Browser.windows.Window | undefined = await browser.windows.create({
    url: browser.runtime.getURL(`/player.html?id=${encodeURIComponent(key)}`),
    type: 'popup',
    width,
    height,
    focused: true,
  });
  const windowId = win?.id;
  if (windowId !== undefined)
    showing[String(windowId)] = { key, ...(ruleIds.length ? { ruleIds } : {}) };
  else await Promise.all(ruleIds.map((r) => removeHeaderRule(r)));
  await saveOpenWindows(showing);
  diag({
    area: 'popup',
    level: 'info',
    type: 'action',
    mediaId: media.id,
    ...(spec.tabId !== undefined ? { tabId: spec.tabId } : {}),
    detail: `player opened for ${media.kind ?? 'video'}${spec.blocked ? ' (blocked)' : ''}`,
    data: { windowId, kind: spec.kind, qualities: spec.qualities.length },
  });
  return spec;
}

/** Forgets a closed window: its header rule goes, its spec is kept until the next Play. */
export async function playerWindowClosed(windowId: number): Promise<void> {
  const showing = await openWindows();
  const o = showing[String(windowId)];
  if (!o) return;
  delete showing[String(windowId)];
  await saveOpenWindows(showing);
  await Promise.all((o.ruleIds ?? []).map((r) => removeHeaderRule(r)));
}

/**
 * After a worker restart: a player window that is gone gives back its rule. Called at startup,
 * because `windows.onRemoved` reached a worker that no longer remembered the window.
 */
export async function reconcilePlayers(): Promise<void> {
  const showing = await openWindows();
  let changed = false;
  for (const [id, o] of Object.entries(showing)) {
    try {
      await browser.windows.get(Number(id));
    } catch {
      await Promise.all((o.ruleIds ?? []).map((r) => removeHeaderRule(r)));
      delete showing[id];
      changed = true;
    }
  }
  if (changed) await saveOpenWindows(showing);
}
