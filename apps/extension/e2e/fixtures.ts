/// <reference types="chrome" />

import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type FixtureUrls, fixtureUrls, HOST_RULES, HOSTS } from '@downloader-extension/fixtures';
import {
  type BrowserContext,
  test as base,
  chromium,
  type Page,
  type Worker,
} from '@playwright/test';

export const EXTENSION_DIR = join(import.meta.dirname, '../.output/chrome-mv3');
export const SHOTS_DIR = join(import.meta.dirname, '../test-results/screens');

/**
 * One persistent context with the built extension per Playwright worker, reused by every test in
 * it (a cold launch costs seconds); pages are closed after each test. Always headless, always the
 * bundled Chromium (`channel: 'chromium'`), throwaway profile — never a visible window
 * (learnings/001). *.dlext.test resolves to the fixture server inside this browser only.
 */
/**
 * Real sites: the whole browser — the extension's own fetches too, not only the page — presents
 * as the Chrome it is. "HeadlessChrome" in the worker's requests got Dailymotion's one-quality
 * answer (plan 063).
 */
const CHROME_MAJOR = (() => {
  try {
    const browsers = createRequire(import.meta.url)('playwright-core/browsers.json') as {
      browsers: { name: string; browserVersion?: string }[];
    };
    return browsers.browsers.find((b) => b.name === 'chromium')?.browserVersion?.split('.')[0];
  } catch {
    return undefined;
  }
})();
const REAL_UA = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR ?? '140'}.0.0.0 Safari/537.36`;

export const test = base.extend<
  { serviceWorker: Worker; extensionId: string; closePages: undefined },
  {
    downloadsDir: string;
    sharedContext: BrowserContext;
    workerExtensionId: string;
    fixtures: FixtureUrls;
  }
>({
  downloadsDir: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature
    async ({}, use) => {
      const dir = mkdtempSync(join(tmpdir(), 'downloader-extension-dl-'));
      try {
        await use(dir);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    { scope: 'worker' },
  ],
  sharedContext: [
    async ({ downloadsDir }, use) => {
      const port = process.env.DLEXT_FIXTURE_PORT;
      const profile = mkdtempSync(join(tmpdir(), 'downloader-extension-e2e-'));
      const context = await chromium.launchPersistentContext(profile, {
        channel: 'chromium',
        headless: true,
        acceptDownloads: true,
        downloadsPath: downloadsDir,
        // Real sites (plan 081): YouTube's attestation rejects a browser that says it is
        // automated; real-site runs present as an ordinary Chrome.
        ...(process.env.DLEXT_REAL ? { ignoreDefaultArgs: ['--enable-automation'] } : {}),
        args: [
          ...(process.env.DLEXT_REAL
            ? ['--disable-blink-features=AutomationControlled', `--user-agent=${REAL_UA}`]
            : []),
          `--disable-extensions-except=${EXTENSION_DIR}`,
          `--load-extension=${EXTENSION_DIR}`,
          HOST_RULES,
          // Fixture origins count as secure (EME, WebCrypto need it), like the https sites they mimic.
          `--unsafely-treat-insecure-origin-as-secure=${Object.values(HOSTS)
            .map((h) => `http://${h}:${port}`)
            .join(',')}`,
          // WebRTC loopback (D18) needs real host candidates; mDNS names don't resolve headless.
          '--disable-features=WebRtcHideLocalIpsWithMdns',
          '--autoplay-policy=no-user-gesture-required',
        ],
      });
      try {
        await use(context);
      } finally {
        await context.close();
        rmSync(profile, { recursive: true, force: true });
      }
    },
    { scope: 'worker' },
  ],
  workerExtensionId: [
    async ({ sharedContext }, use) => {
      const sw =
        sharedContext.serviceWorkers()[0] ?? (await sharedContext.waitForEvent('serviceworker'));
      await use(new URL(sw.url()).host);
    },
    { scope: 'worker' },
  ],
  fixtures: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright fixture signature
    async ({}, use) => {
      const port = Number(process.env.DLEXT_FIXTURE_PORT);
      if (!port)
        throw new Error('fixture server not running — e2e/global-setup.ts sets DLEXT_FIXTURE_PORT');
      await use(fixtureUrls(port));
    },
    { scope: 'worker' },
  ],
  context: async ({ sharedContext }, use) => {
    await use(sharedContext);
  },
  extensionId: async ({ workerExtensionId }, use) => {
    await use(workerExtensionId);
  },
  // The live background worker, woken if Chrome (or a test) stopped it. Ready = its top level
  // has run and its listeners exist; a cold profile can otherwise load the first page before the
  // worker is listening (a real install never does).
  serviceWorker: async ({ context, extensionId }, use) => {
    const alive = async (w: Worker) => w.evaluate(() => true).catch(() => false);
    let sw: Worker | undefined;
    for (const w of context.serviceWorkers())
      if (w.url().includes(extensionId) && (await alive(w))) sw = w;
    if (!sw) {
      const page = await context.newPage();
      const woke = context.waitForEvent('serviceworker');
      await page.goto(`chrome-extension://${extensionId}/popup.html`);
      await page.evaluate(() => chrome.runtime.sendMessage({ capability: 'system.info' }));
      sw = await woke;
      await page.close();
    }
    const ready = sw;
    await base.expect
      .poll(() => ready.evaluate(() => chrome.webRequest.onResponseStarted.hasListeners()), {
        timeout: 30_000,
      })
      .toBe(true);
    await use(ready);
  },
  closePages: [
    async ({ context, workerExtensionId }, use) => {
      await use(undefined);
      // Jobs a test left running would hold Chrome's 6 connections per host for the next one.
      const jobs = await capability<{ id: string; state: string }[]>(
        context,
        workerExtensionId,
        'downloads.list',
      ).catch(() => ({ ok: false, data: [] }));
      for (const j of jobs.data ?? [])
        if (['queued', 'running', 'paused'].includes(j.state))
          await capability(context, workerExtensionId, 'downloads.cancel', { jobId: j.id }).catch(
            () => {},
          );
      // What one test taught the queue about a host must not steer the next test's method.
      await context
        .serviceWorkers()[0]
        ?.evaluate(() => chrome.storage.local.remove('browserRefusedHosts'))
        .catch(() => {});
      await Promise.all(context.pages().map((p) => p.close().catch(() => {})));
      // The browser is shared per worker: no test may inherit another's login.
      await context.clearCookies();
    },
    { auto: true },
  ],
});

export const expect = test.expect;

/** Arms console/pageerror/requestfailed listeners BEFORE navigation (rules/web.md 0-1a). */
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  return errors;
}

/** Full-page screenshot under test-results/screens for the agent's visual pass. */
export async function shoot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(SHOTS_DIR, `${name}.png`), fullPage: true });
}

/** Waits for a fixture page's <body data-state> to leave `loading`; returns the final state. */
export async function fixtureState(page: Page, timeout = 20_000): Promise<string> {
  await page.waitForFunction(() => document.body?.dataset.state !== 'loading', null, { timeout });
  return (await page.locator('#status').textContent()) ?? '';
}

const extensionPages = new WeakMap<BrowserContext, Promise<Page>>();

/**
 * Calls a background capability the way the popup does — runtime messaging from an extension
 * page — and returns its `{ ok, data | error }` envelope. One extension page per context is
 * reused (reopened after the per-test cleanup), so polling costs milliseconds, not page loads.
 */
export async function capability<T = unknown>(
  context: BrowserContext,
  extensionId: string,
  name: string,
  input?: unknown,
): Promise<{ ok: boolean; data?: T; error?: unknown }> {
  let pending = extensionPages.get(context);
  let page = pending ? await pending : undefined;
  if (!page || page.isClosed()) {
    // The page under test keeps the foreground: a background tab stops requestAnimationFrame,
    // and canvas players (D17) stop drawing.
    const front = context
      .pages()
      .filter((p) => !p.url().startsWith('chrome-extension://'))
      .at(-1);
    pending = context.newPage().then(async (p) => {
      await p.goto(`chrome-extension://${extensionId}/popup.html`);
      await front?.bringToFront().catch(() => {});
      return p;
    });
    extensionPages.set(context, pending);
    page = await pending;
  }
  return page.evaluate(([capability, input]) => chrome.runtime.sendMessage({ capability, input }), [
    name,
    input,
  ] as const);
}
