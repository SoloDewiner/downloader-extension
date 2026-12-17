// Per-tab MediaRegistry, kept in memory and mirrored to chrome.storage.session: the MV3 service
// worker is killed after ~30 s idle, and a popup opened later must still see what was detected.
import { MediaRegistry, type RegistryState } from '@downloader-extension/core';

const registries = new Map<number, Promise<MediaRegistry>>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const listeners = new Set<(tabId: number, registry: MediaRegistry) => void>();

const keyOf = (tabId: number) => `detect:tab:${tabId}`;

export function registryFor(tabId: number): Promise<MediaRegistry> {
  let p = registries.get(tabId);
  if (!p) {
    p = browser.storage.session
      .get(keyOf(tabId))
      .then((got) => new MediaRegistry(got[keyOf(tabId)] as RegistryState | undefined));
    registries.set(tabId, p);
  }
  return p;
}

/** Call after every change: notifies listeners now, persists shortly after (debounced). */
export async function changed(tabId: number): Promise<void> {
  const registry = await registryFor(tabId);
  for (const l of listeners) l(tabId, registry);
  clearTimeout(timers.get(tabId));
  timers.set(
    tabId,
    setTimeout(() => {
      timers.delete(tabId);
      void browser.storage.session.set({ [keyOf(tabId)]: registry.toJSON() });
    }, 150),
  );
}

export function onChange(listener: (tabId: number, registry: MediaRegistry) => void): void {
  listeners.add(listener);
}

export async function forget(tabId: number): Promise<void> {
  registries.delete(tabId);
  clearTimeout(timers.get(tabId));
  timers.delete(tabId);
  await browser.storage.session.remove(keyOf(tabId));
}

/** Re-notifies every tab in memory (settings that change what is listed, plan 057). */
export async function refreshAll(): Promise<void> {
  for (const tabId of registries.keys()) await changed(tabId);
}
