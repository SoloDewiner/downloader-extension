/// <reference types="chrome" />
// Plan 134/135: the control bar sits at the bottom (fullscreen included), the bars hide when idle,
// arrow keys move the film and change the volume, each with a popup that goes away again.
import { expect, shoot, test } from './fixtures.ts';
import { openPlayer } from './helpers.ts';

test('134/135: bottom bar, auto-hide, arrow-key seek and volume with popups', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.setTimeout(90_000);
  const t = { context, extensionId, serviceWorker, fixtures };
  const { player } = await openPlayer(t, 'd1', 'd1/video.webm');
  const video = player.getByTestId('player-video');
  await expect
    .poll(() => video.evaluate((v) => (v as HTMLVideoElement).readyState), { timeout: 20_000 })
    .toBeGreaterThanOrEqual(2);
  const time = () => video.evaluate((v) => (v as HTMLVideoElement).currentTime);
  const vol = () => video.evaluate((v) => (v as HTMLVideoElement).volume);
  const popup = (id: string) => player.locator(`.vp-osd-item[data-osd="${id}"]`);

  // The buttons live in the bottom bar, fullscreen too; the title strip is on top.
  const bottom = player.locator('.vp-bottom');
  await expect(bottom.getByTestId('player-fullscreen')).toHaveCount(1);
  await expect(bottom.getByTestId('player-pip')).toHaveCount(1);
  await expect(bottom.locator('.vp-seek-thumb')).toHaveCount(1);
  await player
    .locator('.vp-top')
    .getByTestId('player-fullscreen')
    .count()
    .then((n) => expect(n).toBe(0));

  // Keys, on a paused film so the clock does not move on its own.
  await video.evaluate((v) => {
    (v as HTMLVideoElement).pause();
    (v as HTMLVideoElement).currentTime = 0;
  });
  await player.keyboard.press('ArrowRight');
  expect(await time()).toBeCloseTo(5, 0);
  await expect(popup('seek')).toContainText('5 s');
  await shoot(player, 'controls-seek-popup');
  await player.keyboard.press('ArrowRight');
  expect(await time()).toBeCloseTo(10, 0);
  await expect(popup('seek')).toContainText('5 s'); // each press shows its own step (plan 148)
  await expect(popup('seek')).toHaveCount(0, { timeout: 3000 });
  await player.keyboard.press('ArrowLeft');
  expect(await time()).toBeCloseTo(5, 0);
  await expect(popup('seek')).toContainText('5 s');
  await player.waitForTimeout(1100);
  await video.evaluate((v) => {
    (v as HTMLVideoElement).currentTime = 0;
  });
  await player.keyboard.press('Shift+ArrowRight');
  expect(await time()).toBeCloseTo(20, 0); // 30 s, held to the end of a 20 s film
  await expect(popup('seek')).toContainText('30 s');

  await video.evaluate((v) => {
    (v as HTMLVideoElement).volume = 1;
  });
  await player.keyboard.press('ArrowDown');
  expect(await vol()).toBeCloseTo(0.95, 2);
  await expect(popup('volume')).toContainText('95%');
  // The card stays where it is while it animates (it used to jump off its place): sample its
  // centre every 25 ms across a new key press.
  const sampler = player.evaluate(
    () =>
      new Promise<{ x: number[]; y: number[] }>((res) => {
        const out = { x: [] as number[], y: [] as number[] };
        let n = 0;
        const iv = setInterval(() => {
          const r = document
            .querySelector('.vp-osd-item[data-osd="volume"]')
            ?.getBoundingClientRect();
          if (r) {
            out.x.push(r.left + r.width / 2);
            out.y.push(r.top + r.height / 2);
          }
          if (++n >= 12) {
            clearInterval(iv);
            res(out);
          }
        }, 25);
      }),
  );
  await player.keyboard.press('ArrowDown');
  const seen = await sampler;
  expect(seen.x.length).toBeGreaterThan(5);
  expect(Math.max(...seen.x) - Math.min(...seen.x), 'card x').toBeLessThan(8);
  expect(Math.max(...seen.y) - Math.min(...seen.y), 'card y').toBeLessThan(8);
  await shoot(player, 'controls-volume-popup');
  await player.keyboard.press('ArrowUp');
  expect(await vol()).toBeCloseTo(0.95, 2);
  await expect(popup('volume')).toHaveCount(0, { timeout: 3000 });

  // Paused: the bars stay. Playing and left alone: they hide; a mouse move brings them back.
  await shoot(player, 'controls-visible');
  await bottom.getByTestId('player-settings').click();
  await expect(player.locator('.vp-menu')).toBeVisible();
  await expect(player.locator('.vp-menu').getByTestId('player-speed')).toHaveCount(1);
  await expect(player.locator('.vp-menu').getByTestId('player-sound')).toHaveCount(1);
  await shoot(player, 'controls-menu');
  await player.keyboard.press('Escape');
  await expect(player.locator('.vp-menu')).toBeHidden();
  await player.waitForTimeout(3600);
  await expect(player.locator('.vp')).not.toHaveClass(/vp-idle/);
  await video.evaluate(async (v) => {
    (v as HTMLVideoElement).muted = true;
    (v as HTMLVideoElement).currentTime = 0;
    await (v as HTMLVideoElement).play();
  });
  await player.mouse.move(640, 300);
  await expect(player.locator('.vp')).toHaveClass(/vp-idle/, { timeout: 8000 });
  await shoot(player, 'controls-hidden');
  await player.mouse.move(420, 320);
  await expect(player.locator('.vp')).not.toHaveClass(/vp-idle/);
  await player.close();
});
