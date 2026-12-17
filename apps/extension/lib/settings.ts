// Settings in chrome.storage.local under `settings` (only what differs from the defaults),
// merged over core defaults. Pages and the worker read them; the options page saves them.
// From core's `settings` entry, not its index: UI pages must not bundle the manifest parsers
// the index re-exports (plan 036).
import {
  cleanSettings,
  type DeepPartial,
  diffSettings,
  mergeSettings,
  type Settings,
} from '@downloader-extension/core/settings';

export async function getSettings(): Promise<Settings> {
  const got = await browser.storage.local.get('settings');
  return mergeSettings(got.settings as DeepPartial<Settings> | undefined);
}

/** settings.update: merges a partial (cleaned: unknown keys dropped, numbers clamped). */
export async function updateSettings(patch: unknown): Promise<Settings> {
  const cur = await getSettings();
  const clean = cleanSettings(patch);
  const next = mergeSettings({ ...diffSettings(cur) });
  for (const [g, v] of Object.entries(clean)) {
    if (g === 'sites') next.sites = v as Settings['sites'];
    else Object.assign((next as unknown as Record<string, object>)[g] as object, v);
  }
  await browser.storage.local.set({ settings: diffSettings(next) });
  return next;
}

/** settings.reset: everything back to the defaults. */
export async function resetSettings(): Promise<Settings> {
  await browser.storage.local.remove('settings');
  return getSettings();
}

/** Applies the theme setting to an extension page (system = follow the OS). */
export async function applyTheme(): Promise<void> {
  try {
    const { theme } = (await getSettings()).appearance;
    if (theme === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  } catch {}
}

/** storage.local: ms from opening the popup to its first card, last time it showed one (plan 036). */
export const POPUP_SPEED_KEY = 'popupSpeed';
