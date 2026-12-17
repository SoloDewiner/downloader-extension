/// <reference types="chrome" />
// `chrome` here runs inside the extension (serviceWorker/page.evaluate), typed by @types/chrome.
import { capability, collectErrors, expect, shoot, test } from './fixtures.ts';

test('service worker starts and the manifest is the Dev build', async ({ serviceWorker }) => {
  expect(serviceWorker.url()).toMatch(/^chrome-extension:\/\/[a-p]{32}\/background\.js$/);
  const manifest = await serviceWorker.evaluate(() => chrome.runtime.getManifest());
  expect(manifest.name).toBe('Downloader Extension Dev');
  expect(manifest.version_name).toBe('0.1.0-dev');
  expect(manifest.manifest_version).toBe(3);
  // Only the hidden recorder frame (plan 010), behind a per-session URL pages can't probe.
  expect(manifest.web_accessible_resources).toEqual([
    { resources: ['recorder.html'], matches: ['<all_urls>'], use_dynamic_url: true },
  ]);
  // @types/chrome's manifest type predates `world`; read it as data.
  const scripts = (manifest.content_scripts ?? []) as { world?: string }[];
  expect(scripts.map((c) => c.world ?? 'ISOLATED')).toEqual(['ISOLATED', 'MAIN']);
});

test('system.info capability answers over runtime messaging', async ({ context, extensionId }) => {
  expect(await capability(context, extensionId, 'system.info')).toEqual({
    ok: true,
    data: {
      name: 'Downloader Extension Dev',
      version: '0.1.0',
      versionName: '0.1.0-dev',
      channel: 'dev',
    },
  });
});

for (const [file, title, width] of [
  ['manager', 'Downloads', 1280],
  ['options', 'Settings', 1280],
] as const) {
  test(`${file} page renders in both themes`, async ({ context, extensionId }) => {
    const page = await context.newPage();
    const errors = collectErrors(page);
    await page.setViewportSize({ width, height: 720 });
    await page.goto(`chrome-extension://${extensionId}/${file}.html`);
    await expect(page.locator('header')).toContainText('Downloader Extension Dev');
    await expect(page.locator('h1')).toHaveText(title);
    await expect(page).toHaveTitle(`Downloader Extension Dev — ${title}`);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await shoot(page, `${file}-${scheme}`);
    }
    // Dark theme (the last one emulated): a near-black ground.
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const [r = 255, g = 255, b = 255] = (bg.match(/\d+/g) ?? []).map(Number);
    expect(Math.max(r, g, b)).toBeLessThan(30);
    expect(errors).toEqual([]);
  });
}
