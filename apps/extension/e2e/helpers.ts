/// <reference types="chrome" />
// Shared e2e steps: find a tab, call a capability, wait for detection and for a job to end,
// and check a finished file probes as its source (learnings/004).
import { existsSync } from 'node:fs';
import type { Job, Media, PlaySpec } from '@downloader-extension/core';
import { type Expect, mismatches, probe } from '@downloader-extension/fixtures';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { capability, expect, fixtureState } from './fixtures.ts';

export async function tabIdOf(sw: Worker, page: Page): Promise<number> {
  const url = page.url();
  return sw.evaluate(async (u) => {
    const t = (await chrome.tabs.query({})).find((x) => x.url === u);
    if (t?.id === undefined) throw new Error(`no tab for ${u}`);
    return t.id;
  }, url);
}

export async function call<T>(
  context: BrowserContext,
  id: string,
  name: string,
  input?: unknown,
): Promise<T> {
  const res = await capability<T>(context, id, name, input);
  if (!res.ok) throw new Error(`${name}: ${String(res.error)}`);
  return res.data as T;
}

/** Opens a fixture page and waits until `path` is a detected Media; returns it with the tab. */
export async function detected(
  context: BrowserContext,
  sw: Worker,
  extensionId: string,
  pageUrl: string,
  path: string,
): Promise<{ tabId: number; media: Media; page: Page }> {
  const page = await context.newPage();
  await page.goto(pageUrl);
  await fixtureState(page);
  const tabId = await tabIdOf(sw, page);
  let media: Media | undefined;
  await expect
    .poll(
      async () => {
        const list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        media = list.find((m) => m.sources[0]?.url.includes(`/${path}`));
        return !!media;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  return { tabId, media: media as Media, page };
}

/**
 * Chrome's own name for every download it starts. Playwright stores files under GUID names
 * (learnings/005), so the disk name proves nothing; this is the suggested name, i.e. what the
 * file is called outside Playwright. `Browser.setDownloadBehavior` only enables the event —
 * Playwright's own download path still applies.
 */
export async function watchSuggestedNames(context: BrowserContext): Promise<{
  names: { url: string; filename: string }[];
  close: () => Promise<void>;
}> {
  const browser = context.browser();
  if (!browser) throw new Error('no browser');
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send('Browser.setDownloadBehavior', {
    behavior: 'allowAndName',
    downloadPath: process.env.TMPDIR ?? '/tmp',
    eventsEnabled: true,
  });
  const names: { url: string; filename: string }[] = [];
  cdp.on('Browser.downloadWillBegin', (e: { url: string; suggestedFilename: string }) =>
    names.push({ url: e.url, filename: e.suggestedFilename }),
  );
  return { names, close: () => cdp.detach() };
}

export async function finished(
  context: BrowserContext,
  extensionId: string,
  jobId: string,
  timeout = 30_000,
): Promise<Job> {
  let job: Job | undefined;
  await expect
    .poll(
      async () => {
        job = (await call<Job[]>(context, extensionId, 'downloads.list')).find(
          (j) => j.id === jobId,
        );
        return job?.state;
      },
      { timeout, message: 'job did not end' },
    )
    .toMatch(/^(done|failed|canceled)$/)
    .catch((e) => {
      // Say where it got stuck: method, note, bytes, Chrome's own download state.
      console.log(`stuck job: ${JSON.stringify(job)}`);
      throw e;
    });
  return job as Job;
}

export async function expectProbes(job: Job, expect_: Expect): Promise<void> {
  expect(job.state, job.error).toBe('done');
  expect(existsSync(job.path ?? '')).toBe(true);
  expect(mismatches(await probe(job.path ?? ''), expect_)).toEqual([]);
}

/** Names of the job folders in the extension's spool (OPFS), read from an extension page. */
export async function spoolEntries(
  context: BrowserContext,
  extensionId: string,
): Promise<string[]> {
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/popup.html`);
    return await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('spool', { create: true });
      const names: string[] = [];
      // biome-ignore lint/suspicious/noExplicitAny: directory iteration is untyped here
      for await (const name of (dir as any).keys()) names.push(name);
      return names;
    });
  } finally {
    await page.close();
  }
}

/**
 * What a person would see in a popup (plan 051): its document never scrolls, nothing sticks
 * out below it, and the header is on screen.
 */
export async function popupIntact(page: Page, where = ''): Promise<void> {
  const at = await page.evaluate(() => ({
    scrollY: window.scrollY,
    docTop: document.scrollingElement?.scrollTop ?? 0,
    docHeight: document.scrollingElement?.scrollHeight ?? 0,
    rootTop: document.getElementById('root')?.getBoundingClientRect().top ?? -1,
  }));
  expect(at, `the popup document must never scroll ${where}`).toMatchObject({
    scrollY: 0,
    docTop: 0,
    rootTop: 0,
  });
  expect(at.docHeight, `nothing may stick out below the popup ${where}`).toBeLessThanOrEqual(600);
  await expect(page.locator('header'), `header on screen ${where}`).toBeInViewport();
}

/** Opens the player for one detected Media and hands back its window. */
export async function openPlayer(
  t: {
    context: BrowserContext;
    extensionId: string;
    serviceWorker: Worker;
    fixtures: { page: (id: string) => string };
  },
  pageId: string,
  path: string,
): Promise<{ player: Page; media: Media; spec: PlaySpec }> {
  const { tabId, media } = await detected(
    t.context,
    t.serviceWorker,
    t.extensionId,
    t.fixtures.page(pageId),
    path,
  );
  const next = t.context.waitForEvent('page', { timeout: 20_000 });
  const spec = await call<PlaySpec>(t.context, t.extensionId, 'playback.open', {
    tabId,
    mediaId: media.id,
  });
  const player = await next;
  await player.waitForLoadState('domcontentloaded');
  return { player, media, spec };
}
