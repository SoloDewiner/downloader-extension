// Toolbar state per tab: count of detected Media on the badge, violet icon when there is
// something, grey when there is nothing (popup stays clickable for Force capture).
// The count is what the popup lists: the detection filters apply (plan 057).
import type { MediaRegistry } from '@downloader-extension/core';
import { filterMedia, rulesFrom } from '@downloader-extension/core/view';
import { getSettings } from '../settings.ts';

const icon = (prefix: '' | 'idle-') =>
  Object.fromEntries([16, 32, 48, 128].map((s) => [s, `/icon/${prefix}${s}.png`]));

export async function initBadge(): Promise<void> {
  await browser.action.setIcon({ path: icon('idle-') });
  await browser.action.setBadgeBackgroundColor({ color: '#6d28d9' });
  await browser.action.setBadgeTextColor?.({ color: '#ffffff' });
}

export async function showCount(tabId: number, registry: MediaRegistry): Promise<void> {
  try {
    const [settings, tab] = await Promise.all([getSettings(), browser.tabs.get(tabId)]);
    let host: string | undefined;
    try {
      host = tab.url ? new URL(tab.url).hostname : undefined;
    } catch {}
    const n = filterMedia(registry.list(), rulesFrom(settings, host)).shown.filter(
      (m) => settings.detection.showDrm || !m.drm,
    ).length;
    await browser.action.setBadgeText({ tabId, text: n ? String(n) : '' });
    await browser.action.setIcon({ tabId, path: icon(n ? '' : 'idle-') });
  } catch {
    // Tab closed between the change and the update.
  }
}
