// Download from a link (plan 032): the page is opened in a background tab — not focused,
// muted — so detection runs exactly as if the user had opened it; the popup shows that tab's
// videos. Link tabs close themselves once their downloads end, or when the user goes back.
import { ACTIVE_STATES } from '@downloader-extension/core';
import { getSettings } from '../settings.ts';
import { db } from './db.ts';

const KEY = 'linktabs';
type LinkTabs = Record<string, { url: string; openedAt: number }>;

async function all(): Promise<LinkTabs> {
  return ((await browser.storage.session.get(KEY))[KEY] as LinkTabs | undefined) ?? {};
}
async function save(tabs: LinkTabs): Promise<void> {
  await browser.storage.session.set({ [KEY]: tabs });
}

/** detection.openLink */
export async function openLink(url: string): Promise<{ tabId: number; url: string }> {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new Error('That is not a link (it should start with https://)');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:')
    throw new Error('Only web links (http/https) can be opened');
  const tab = await browser.tabs.create({ url: u.href, active: false });
  if (tab.id === undefined) throw new Error('Chrome did not open the tab');
  await browser.tabs.update(tab.id, { muted: true }).catch(() => {});
  const tabs = await all();
  tabs[tab.id] = { url: u.href, openedAt: Date.now() };
  await save(tabs);
  return { tabId: tab.id, url: u.href };
}

async function hasActiveJobs(tabId: number): Promise<boolean> {
  const jobs = await db.jobs
    .where('state')
    .anyOf([...ACTIVE_STATES])
    .toArray();
  return jobs.some((j) => j.tabId === tabId);
}

/** detection.closeLink: the user went back; close the tab unless something still downloads from it. */
export async function closeLink(tabId: number): Promise<{ closed: boolean }> {
  const tabs = await all();
  if (!tabs[tabId]) return { closed: false };
  if (await hasActiveJobs(tabId)) return { closed: false };
  delete tabs[tabId];
  await save(tabs);
  await browser.tabs.remove(tabId).catch(() => {});
  return { closed: true };
}

/** After a job ends: a link tab with nothing left to do closes. */
export async function afterJob(tabId: number | undefined): Promise<void> {
  if (tabId === undefined) return;
  const tabs = await all();
  if (!tabs[tabId] || (await hasActiveJobs(tabId))) return;
  if (!(await getSettings()).links.closeWhenDone) return;
  delete tabs[tabId];
  await save(tabs);
  await browser.tabs.remove(tabId).catch(() => {});
}

export async function isLinkTab(tabId: number): Promise<boolean> {
  return !!(await all())[tabId];
}

/** A closed link tab is forgotten. */
export function watchLinkTabs(): void {
  browser.tabs.onRemoved.addListener(async (tabId) => {
    const tabs = await all();
    if (!tabs[tabId]) return;
    delete tabs[tabId];
    await save(tabs);
  });
}
