/// <reference types="chrome" />
// «Download» row and «Recent» list in the player's settings menu (plan 141).
import type { Job } from '@downloader-extension/core';
import { expect, test } from './fixtures.ts';
import { call, openPlayer } from './helpers.ts';

test('141: Download queues the video; Recent lists the last played and reopens it', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.setTimeout(90_000);
  const t = { context, extensionId, serviceWorker, fixtures };
  const first = await openPlayer(t, 'd1', 'd1/video.webm');
  const video = first.player.getByTestId('player-video');
  await video.evaluate((v) => (v as HTMLVideoElement).play().catch(() => {}));
  // Played → remembered; the player's own entry is not listed in its own menu.
  await first.player.getByTestId('player-settings').click();
  await expect(first.player.getByTestId('player-recent')).toHaveCount(1);
  await first.player.getByTestId('player-download').click();
  await expect(first.player.locator('.vp-menu-note')).toContainText('queued');
  await expect
    .poll(async () => (await call<Job[]>(context, extensionId, 'downloads.list')).length)
    .toBeGreaterThan(0);

  // A second video: its menu shows the first, and clicking it opens that video again.
  await expect
    .poll(() =>
      serviceWorker.evaluate(
        async () =>
          (
            (await chrome.storage.local.get('player:recent'))['player:recent'] as
              | unknown[]
              | undefined
          )?.length ?? 0,
      ),
    )
    .toBeGreaterThan(0);
  // Still open → Recent would just raise it; closed → it opens again.
  await first.player.close();
  const second = await openPlayer(t, 'd4', 'd4/master.m3u8');
  await second.player.getByTestId('player-settings').click();
  // Other tests in the same profile played videos too: pick this test's first by its title.
  const label =
    first.spec.title.length > 28 ? `${first.spec.title.slice(0, 27)}…` : first.spec.title;
  const item = second.player.getByTestId('player-recent-item').filter({ hasText: label }).first();
  await expect(item).toHaveCount(1);
  const reopened = context.waitForEvent('page', { timeout: 20_000 });
  await item.click();
  const again = await reopened;
  await again.waitForLoadState('domcontentloaded');
  await expect(again.getByTestId('player-video')).toHaveCount(1);
});

test('146: the ring never shows while playing or paused by the viewer', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  test.setTimeout(90_000);
  const { player } = await openPlayer(
    { context, extensionId, serviceWorker, fixtures },
    'd1',
    'd1/video.webm',
  );
  const video = player.getByTestId('player-video');
  const ring = player.getByTestId('player-load-percent');
  await expect
    .poll(() => video.evaluate((v) => (v as HTMLVideoElement).readyState), { timeout: 20_000 })
    .toBeGreaterThanOrEqual(3);
  await video.evaluate((v) => (v as HTMLVideoElement).play().catch(() => {}));
  await expect(ring).toBeHidden({ timeout: 5000 });
  await video.evaluate((v) => (v as HTMLVideoElement).pause());
  await player.waitForTimeout(1500);
  await expect(ring).toBeHidden();
  await video.evaluate((v) => (v as HTMLVideoElement).play().catch(() => {}));
  await player.waitForTimeout(1500);
  await expect(ring).toBeHidden();
});
