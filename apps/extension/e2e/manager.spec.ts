/// <reference types="chrome" />
// Plan 013: the Downloads page against real jobs — rows, controls, remove, diagnostics.
import type { DiagEvent, Job, Media } from '@downloader-extension/core';
import { expect, fixtureState, shoot, test } from './fixtures.ts';
import { call, finished, tabIdOf } from './helpers.ts';

test('a finished download is in the library with its facts; remove forgets it; diagnostics logged it', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d1-mirrors'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  let media: Media | undefined;
  await expect
    .poll(async () => {
      media = (await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId }))[0];
      return media?.sources.length ?? 0;
    })
    .toBe(2);
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media?.id,
  });
  await finished(context, extensionId, job.id);

  const manager = await context.newPage();
  await manager.setViewportSize({ width: 1180, height: 800 });
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
  const row = manager.getByTestId('row').filter({ hasText: 'A Fixture Show! Episode 7' }).first();
  await expect(row).toContainText('Saved');
  await expect(row).toContainText('MP4');
  await expect(row).toContainText('trying the mirror');
  await shoot(manager, 'manager-library');
  // Plan 046: a saved file has two labelled buttons.
  await expect(row.getByTestId('open-file')).toHaveText('Open file');
  await expect(row.getByTestId('show-file')).toHaveText('Show in folder');
  // With the file in place, Show raises no complaint. (A deleted file can't be proven here:
  // headless Chrome under Playwright never reports a saved file as gone — owner's hand check.)
  await row.getByTestId('show-file').click();
  await manager.waitForTimeout(1200);
  await expect(manager.getByRole('alert')).toHaveCount(0);

  await manager.getByRole('tab', { name: 'Diagnostics' }).click();
  await expect(manager.locator('table')).toContainText('mirror');
  const events = await call<DiagEvent[]>(context, extensionId, 'library.diagnostics', {
    limit: 50,
  });
  const mine = events.filter((e) => e.jobId === job.id).map((e) => e.type);
  expect(mine).toEqual(expect.arrayContaining(['start', 'mirror', 'done']));
  await shoot(manager, 'manager-diagnostics');

  await manager.getByRole('tab', { name: /Downloads/ }).click();
  const count = await manager.getByTestId('row').count();
  await row.getByTestId('remove').click();
  await expect(manager.getByTestId('row')).toHaveCount(count - 1);
  expect(
    (await call<Job[]>(context, extensionId, 'downloads.list')).some((j) => j.id === job.id),
  ).toBe(false);
});
