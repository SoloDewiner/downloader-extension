/// <reference types="chrome" />
// Plan 125: the extension's own player window — a plain file plays, an HLS stream is read by
// hls.js and offers its qualities, and the spec is resolved before the window ever opens.
import { expect, fixtureState, shoot, test } from './fixtures.ts';
import { openPlayer } from './helpers.ts';

test('Play opens a window that really plays the file', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  // webm: Playwright's Chromium decodes VP8/VP9 but not H.264.
  const { player, spec } = await openPlayer(t, 'd1', 'd1/video.webm');
  expect(spec.kind).toBe('file');
  expect(spec.blocked).toBeUndefined();
  await expect(player.getByTestId('player-video')).toHaveCount(1);
  await expect
    .poll(
      () =>
        player
          .getByTestId('player-video')
          .evaluate((v) => (v as HTMLVideoElement).readyState)
          .catch(() => 0),
      { timeout: 20_000 },
    )
    .toBeGreaterThanOrEqual(2);
  const duration = await player
    .getByTestId('player-video')
    .evaluate((v) => (v as HTMLVideoElement).duration);
  expect(duration).toBeGreaterThan(0);
  await shoot(player, 'player-file');
  await player.close();
});

test('Play on an HLS card reads the stream and offers its qualities', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const t = { context, extensionId, serviceWorker, fixtures };
  const { player, spec } = await openPlayer(t, 'd4', 'd4/master.m3u8');
  expect(spec.kind).toBe('hls');
  const said: string[] = [];
  player.on('console', (m) => said.push(`${m.type()}: ${m.text().slice(0, 200)}`));
  player.on('pageerror', (e) => said.push(`pageerror: ${String(e).slice(0, 200)}`));
  await expect(player.getByTestId('player-video')).toHaveCount(1);
  // The quality menu is filled by hls.js once it has read the master playlist: proof the
  // window's own request to the stream went through, whatever this Chromium can decode.
  await expect
    .poll(
      async () => {
        const n = await player
          .getByTestId('player-quality')
          .locator('option')
          .count()
          .catch(() => 0);
        if (n < 2) {
          const body = await player
            .locator('body')
            .innerText()
            .catch(() => '');
          console.log(
            `player said: ${JSON.stringify(said.slice(-8))} | body: ${body.slice(0, 300)}`,
          );
        }
        return n;
      },
      { timeout: 25_000 },
    )
    .toBeGreaterThan(1);
  await shoot(player, 'player-hls');
  await player.close();
});
