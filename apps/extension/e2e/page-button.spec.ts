// Plan 034: the optional on-player button — absent by default, shown over a video once the
// setting is on, hidden again by a site rule; a click asks the worker to open the popup.
import { expect, fixtureState, shoot, test } from './fixtures.ts';
import { call } from './helpers.ts';

test('on-player button: off by default, on with the setting, off again by a site rule', async ({
  context,
  extensionId,
  serviceWorker: _sw,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d1-mirrors'));
  await fixtureState(page);
  const video = page.locator('video').first();
  const button = page.locator('[data-downloader-extension-button]');
  const hover = async () => {
    await page.bringToFront();
    await page.mouse.move(2, 2);
    await page.waitForTimeout(150);
    await video.hover();
  };
  try {
    await hover();
    await expect(button).toHaveCount(0);

    await call(context, extensionId, 'settings.update', { page: { button: true } });
    await expect(async () => {
      await hover();
      await expect(button.getByRole('button')).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await expect(button.getByRole('button')).toHaveText('Download');
    // The button sits inside the video's box, at its top-right.
    const [v, b] = await Promise.all([
      video.boundingBox(),
      button.getByRole('button').boundingBox(),
    ]);
    if (!v || !b) throw new Error('no boxes');
    expect(b.x + b.width).toBeLessThanOrEqual(v.x + v.width);
    expect(b.y).toBeGreaterThanOrEqual(v.y);
    await shoot(page, 'page-button');

    // A click reaches the worker: the popup opens, or (headless: no toolbar) the button says
    // where to click instead.
    await button.getByRole('button').click();
    await expect(button).toHaveAttribute('data-state', /opened|help/);

    const host = new URL(page.url()).hostname;
    await call(context, extensionId, 'settings.update', {
      sites: { [host]: { pageButton: 'off' } },
    });
    await expect(button).toHaveCount(0);
  } finally {
    await call(context, extensionId, 'settings.reset');
  }
});
