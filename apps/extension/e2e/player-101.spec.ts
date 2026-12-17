/// <reference types="chrome" />
// Plans 100 + 101: the loader is the filling square by default; the screenshot button makes a
// real PNG, shows the Cancel / Copy / Save panel, and Save downloads a file.
import { expect, test } from './fixtures.ts';
import { call } from './helpers.ts';

test('100/101: square loader by default; screenshot panel and a real PNG', async ({
  context,
  extensionId,
  fixtures,
}) => {
  test.setTimeout(120_000);
  await call(context, extensionId, 'settings.update', { playback: { prefetch: 6 } });
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/options.html`);
  await setup.evaluate(
    ([k, u]) =>
      chrome.storage.session.set({
        [k as string]: {
          id: 'p101',
          title: 'p101',
          live: false,
          kind: 'hls',
          url: u,
          headers: {},
          qualities: [],
        },
      }),
    ['player:p101', fixtures.media('vp9hls/index.m3u8')],
  );
  await setup.close();
  const player = await context.newPage();
  await player.goto(
    `chrome-extension://${extensionId}/player.html?id=${encodeURIComponent('player:p101')}`,
  );
  await expect
    .poll(
      () =>
        player.evaluate(
          () => (document.querySelector('video') as HTMLVideoElement | null)?.readyState ?? 0,
        ),
      { timeout: 40_000 },
    )
    .toBeGreaterThanOrEqual(3);
  const style = await player.evaluate(() =>
    document.querySelector('[data-testid="player-load-percent"]')?.getAttribute('data-style'),
  );
  expect(style).toBe('square');
  await player.evaluate(() => {
    const v = document.querySelector('video') as HTMLVideoElement;
    v.muted = true;
    void v.play();
  });
  await player.waitForTimeout(1500);
  await player.getByTestId('player-screenshot').click({ force: true });
  const panel = player.getByTestId('player-shot');
  await expect(panel).toBeVisible();
  for (const id of ['cancel', 'copy', 'save'])
    await expect(player.getByTestId(`player-shot-${id}`)).toBeVisible();
  const png = await player.evaluate(async () => {
    const img = document.querySelector('.vp-shot img') as HTMLImageElement;
    const b = await (await fetch(img.src)).blob();
    const head = new Uint8Array(await b.arrayBuffer()).slice(0, 4);
    return { size: b.size, w: img.naturalWidth, h: img.naturalHeight, head: [...head] };
  });
  console.log(`101 screenshot ${png.w}x${png.h}, ${png.size} bytes, head ${png.head}`);
  expect(png.head).toEqual([0x89, 0x50, 0x4e, 0x47]);
  expect(png.size).toBeGreaterThan(2000);
  await player.screenshot({ path: 'test-results/player-101-panel.png' });
  const dl = player.waitForEvent('download');
  await player.getByTestId('player-shot-save').click();
  const file = await dl;
  expect(file.suggestedFilename()).toMatch(/\.png$/);
  await expect(panel).toHaveCount(0);
  await player.getByTestId('player-screenshot').click({ force: true });
  await player.getByTestId('player-shot-cancel').click();
  await expect(panel).toHaveCount(0);
  await player.close();
});
