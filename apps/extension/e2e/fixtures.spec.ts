// Every fixture page loads in the extension's headless browser and its media really plays
// there; each also carries the placeholder spec its detect/engine plan turns real (learnings/004).
import { FIXTURES } from '@downloader-extension/fixtures';
import { collectErrors, expect, fixtureState, shoot, test } from './fixtures.ts';

/**
 * Duration, buffered span and width of the first <video>, for MSE-fed pages. Span, not end:
 * MPEG-TS in MSE keeps its 1.4 s start PTS, so the end alone overstates the content.
 */
async function played(page: import('@playwright/test').Page) {
  return page
    .locator('video')
    .first()
    .evaluate((v: HTMLVideoElement) => {
      const n = v.buffered.length;
      return {
        duration: v.duration,
        span: n ? v.buffered.end(n - 1) - v.buffered.start(0) : 0,
        width: v.videoWidth,
      };
    });
}

/** Plans whose detection/download specs cover their fixtures (plans/INDEX.md history). */
const LANDED = new Set([4, 5, 6, 7, 8, 9, 10, 11, 23, 26, 31]);

for (const f of FIXTURES) {
  test.describe(`${f.row} ${f.id}`, () => {
    test('page serves and its media loads in the browser', async ({ context, fixtures }) => {
      const page = await context.newPage();
      const errors = collectErrors(page);
      await page.goto(fixtures.page(f.id));
      expect(await fixtureState(page)).toBe('ready');

      if (
        f.id.startsWith('d11-') ||
        ['mse', 'hook'].includes(f.media[0]?.via ?? '') ||
        f.id === 'd7'
      ) {
        const p = await played(page);
        // D15 players fetch by position like real ones (plan 073): ~6 s buffered ahead.
        expect(p.span).toBeGreaterThan(f.id.startsWith('d15') ? 5.5 : 19.5);
        expect(p.span).toBeLessThan(20.5);
        expect(p.width).toBe(1280);
      }
      if (f.id === 'd9') {
        expect(await played(page).then((p) => p.duration)).toBe(Number.POSITIVE_INFINITY);
      }
      if (f.id === 'd18') expect((await played(page)).width).toBe(640);
      if (f.id === 'd20') {
        const frame = page.frameLocator('#cross');
        await expect(frame.locator('body')).toHaveAttribute('data-state', 'ready');
        await page.click('#play');
        await expect(page.locator('body')).toHaveAttribute('data-state', 'lazy-ready');
      }
      if (f.id === 'd12') await expect(page.locator('#eme')).toContainText('com.widevine.alpha');
      await shoot(page, `fixtures/${f.id}`);
      // d1-mirrors serves a dead first mirror on purpose.
      const expected = f.id === 'd1-mirrors' ? errors.filter((e) => !/404/.test(e)) : errors;
      expect(expected).toEqual([]);
    });

    // Placeholder until plan `f.plan` lands: detected → right card/renditions → download probes.
    // Landed plans are covered for real by detection/downloads/segments/record specs.
    if (!LANDED.has(f.plan))
      test.fixme(`detected and downloaded per catalog (plan ${String(f.plan).padStart(3, '0')})`, () => {});
  });
}

test.describe('protections in the browser', () => {
  test('referer+cookie media fails logged out, plays after logging in', async ({
    context,
    fixtures,
  }) => {
    const page = await context.newPage();
    await page.goto(fixtures.page('d1', ['referer', 'cookie']));
    expect(await fixtureState(page)).toMatch(/^error/);

    await page.goto(
      `${fixtures.origin}/login?next=${encodeURIComponent('/p/d1?protect=referer,cookie')}`,
    );
    await page.click('#login');
    await page.waitForURL(/\/p\/d1/);
    expect(await fixtureState(page)).toBe('ready');
  });

  test('AES-128 key behind cookie+signed plays after login', async ({ context, fixtures }) => {
    const page = await context.newPage();
    await page.goto(
      `${fixtures.origin}/login?next=${encodeURIComponent('/p/d5?protect=cookie,signed')}`,
    );
    await page.click('#login');
    await page.waitForURL(/\/p\/d5/);
    expect(await fixtureState(page)).toBe('ready');
  });

  test('origin-checked media plays via CORS from the page', async ({ context, fixtures }) => {
    const page = await context.newPage();
    const errors = collectErrors(page);
    await page.goto(fixtures.page('d1', ['origin']));
    expect(await fixtureState(page)).toBe('ready');
    expect(errors).toEqual([]);
  });

  test('expired signed URL fails to load', async ({ context, fixtures }) => {
    const page = await context.newPage();
    await page.goto(`${fixtures.page('d3-ts', ['signed'])}&ttl=-1`);
    expect(await fixtureState(page)).toMatch(/^error/);
  });
});

test('fixture index lists every fixture', async ({ context, fixtures }) => {
  const page = await context.newPage();
  await page.goto(fixtures.origin);
  await expect(page.locator('li')).toHaveCount(FIXTURES.length);
  await shoot(page, 'fixtures/index');
});
