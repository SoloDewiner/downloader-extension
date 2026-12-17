/// <reference types="chrome" />
// Plan 050 (owner, msg 017): pictures of the WHOLE browser — the page, Chrome's toolbar, the
// extension's icon and its popup hanging from it. Playwright can only photograph page content
// and headless Chrome has no window, so this one spec runs a real Chrome window on a virtual
// display (Xvfb, inside the test container on `main` — no screen exists, nothing opens for
// anyone) and grabs that display with ffmpeg. Run by hand:
//   scripts/e2e-remote.sh start 'cd apps/extension && pnpm exec wxt build && DLEXT_BROWSER=1 xvfb-run -a -s "-screen 0 1440x900x24" pnpm exec playwright test e2e/browser.spec.ts'
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureUrls, HOST_RULES } from '@downloader-extension/fixtures';
import { type Browser, type BrowserContext, chromium, expect, test } from '@playwright/test';
import { EXTENSION_DIR, SHOTS_DIR } from './fixtures.ts';

test.skip(!process.env.DLEXT_BROWSER, 'set DLEXT_BROWSER=1 under xvfb-run (main only)');

const PW = process.env.PLAYWRIGHT_BROWSERS_PATH ?? '/ms-playwright';
const W = 1440;
const H = 900;

function grab(name: string): void {
  mkdirSync(SHOTS_DIR, { recursive: true });
  console.log(`BROWSER grab ${name} from ${process.env.DISPLAY}`);
  execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'x11grab',
      '-video_size',
      `${W}x${H}`,
      '-i',
      process.env.DISPLAY ?? ':99',
      '-frames:v',
      '1',
      join(SHOTS_DIR, `${name}.png`),
    ],
    { timeout: 20_000, stdio: ['ignore', 'ignore', 'inherit'] },
  );
}

for (const theme of ['light', 'dark'] as const)
  test(`the whole browser with the popup open (${theme})`, async () => {
    test.setTimeout(120_000);
    const profile = mkdtempSync(join(tmpdir(), 'downloader-extension-headed-'));
    // Chrome is started by hand and attached to over its debugging port: Playwright's own
    // headed launch never gets Chrome's first answer in this container (plan 050).
    const port = 9300 + (theme === 'dark' ? 1 : 0);
    const proc = spawn(
      // The full Chromium (the one `channel: 'chromium'` runs), never the headless shell.
      readdirSync(PW)
        .filter((d) => /^chromium-\d+$/.test(d))
        .map((d) => join(PW, d, 'chrome-linux64', 'chrome'))[0] ?? '',
      [
        `--user-data-dir=${profile}`,
        `--remote-debugging-port=${port}`,
        `--disable-extensions-except=${EXTENSION_DIR}`,
        `--load-extension=${EXTENSION_DIR}`,
        HOST_RULES,
        `--window-size=${W},${H}`,
        '--window-position=0,0',
        '--autoplay-policy=no-user-gesture-required',
        '--no-sandbox',
        '--disable-gpu',
        '--password-store=basic',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-infobars',
        '--test-type',
        ...(theme === 'dark' ? ['--force-dark-mode', '--enable-features=WebUIDarkMode'] : []),
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const said: string[] = [];
    proc.stderr?.on('data', (d: Buffer) => {
      for (const line of d.toString().split('\n'))
        if (line.trim() && !/dbus|DBus|GLib|gcm/.test(line)) said.push(line.slice(0, 200));
    });
    proc.on('exit', (code) => said.push(`exited ${code}`));
    proc.on('error', (e) => said.push(`spawn error ${e.message}`));
    console.log(
      `BROWSER ${theme}: spawned ${proc.spawnfile} pid ${proc.pid} DISPLAY=${process.env.DISPLAY}`,
    );
    let browser: Browser | undefined;
    const t0 = Date.now();
    for (let i = 0; i < 120 && !browser; i++) {
      await new Promise((r) => setTimeout(r, 500));
      browser = await chromium
        .connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 5000 })
        .catch(() => undefined);
    }
    console.log(`BROWSER ${theme}: chrome said ${JSON.stringify(said.slice(-8))}`);
    console.log(`BROWSER ${theme}: attached after ${Date.now() - t0} ms: ${!!browser}`);
    if (!browser) {
      proc.kill('SIGKILL');
      rmSync(profile, { recursive: true, force: true });
      throw new Error('Chrome did not open its debugging port');
    }
    const context = browser.contexts()[0] as BrowserContext;
    try {
      console.log('BROWSER launched');
      // Attached over CDP, the extension's worker is found by its URL.
      let sw = context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'));
      if (!sw) {
        const first = context.pages()[0] ?? (await context.newPage());
        await first.goto('about:blank');
        sw =
          context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://')) ??
          (await context.waitForEvent('serviceworker', { timeout: 20_000 }));
      }
      console.log(`BROWSER ${theme}: worker ${sw.url()}`);
      const worker = sw;
      await expect
        .poll(() => worker.evaluate(() => chrome.webRequest.onResponseStarted.hasListeners()), {
          timeout: 20_000,
        })
        .toBe(true);
      // The icon belongs on the toolbar, as a person pins it.
      await worker.evaluate(() => chrome.action.setBadgeText({ text: '' })).catch(() => {});
      const page = context.pages()[0] ?? (await context.newPage());
      const urls = fixtureUrls(Number(process.env.DLEXT_FIXTURE_PORT));
      await page.goto(urls.page('d4'));
      await page.waitForTimeout(4000);
      grab(`browser-${theme}-1-page`);
      // openPopup may never settle when Chrome has no focused window: don't wait on it.
      const opened = await Promise.race([
        worker
          .evaluate(async () => {
            try {
              await chrome.action.openPopup();
              return 'opened';
            } catch (e) {
              return String(e);
            }
          })
          .catch((e) => String(e)),
        new Promise<string>((r) => setTimeout(() => r('no answer in 8 s'), 8000)),
      ]);
      console.log(`BROWSER ${theme}: openPopup → ${opened}`);
      await page.waitForTimeout(2500);
      grab(`browser-${theme}-2-popup`);
      // The popup is a page of the context while it is open: drive it like a person.
      const popup = context.pages().find((p) => p.url().includes('/popup.html'));
      console.log(`BROWSER ${theme}: popup page ${popup ? 'found' : 'NOT found'}`);
      if (popup) {
        await popup.getByTestId('expand').first().click({ timeout: 10_000 });
        await popup.waitForTimeout(900);
        grab(`browser-${theme}-3-options`);
        await popup.getByText('Audio only', { exact: true }).first().click();
        await popup.getByText('Persian', { exact: true }).first().click();
        await popup.waitForTimeout(600);
        grab(`browser-${theme}-4-audio-persian`);
        await popup.getByTestId('confirm').first().click();
        await popup.waitForTimeout(6000);
        grab(`browser-${theme}-5-saved`);
      }
      expect(opened).toBe('opened');
    } finally {
      await browser.close().catch(() => {});
      proc.kill('SIGKILL');
      rmSync(profile, { recursive: true, force: true });
    }
  });
