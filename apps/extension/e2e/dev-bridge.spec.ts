// Plan 087: the Dev-only page bridge answers from the page with the popup's own capabilities,
// for the tab the page is in — what Claude in Chrome uses to drive the owner's Chrome.

import type { Job, Media } from '@downloader-extension/core';
import { FIXTURES } from '@downloader-extension/fixtures';
import type { Page } from '@playwright/test';
import { expect, fixtureState, test } from './fixtures.ts';
import { finished, tabIdOf } from './helpers.ts';

const d1 = FIXTURES.find((f) => f.id === 'd1');
if (!d1?.media[0]) throw new Error('fixture catalog changed');

/** What an agent runs in the page through Claude in Chrome's javascript tool. */
function bridge<T>(page: Page, capability: string, input?: unknown): Promise<T> {
  return page.evaluate(
    ({ capability, input }) =>
      new Promise<unknown>((resolve, reject) => {
        const id = Math.random().toString(36).slice(2);
        const on = (m: MessageEvent) => {
          const r = (
            m.data as Record<string, { id: string; ok: boolean; data?: unknown; error?: string }>
          )?.__dlext_dev_reply__;
          if (r?.id !== id) return;
          window.removeEventListener('message', on);
          r.ok ? resolve(r.data) : reject(new Error(r.error));
        };
        window.addEventListener('message', on);
        window.postMessage({ __dlext_dev__: { id, capability, input } }, '*');
      }),
    { capability, input },
  ) as Promise<T>;
}

test('page bridge: info, this tab’s media, a download, the log', async ({
  context,
  extensionId,
  serviceWorker,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d1'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);

  expect(await bridge(page, 'system.info')).toMatchObject({
    channel: 'dev',
    name: 'Downloader Extension Dev',
  });

  let media: Media | undefined;
  await expect
    .poll(async () => {
      media = (await bridge<Media[]>(page, 'detection.listMedia')).find((m) =>
        m.sources[0]?.url.includes(`/${d1.media[0]?.path}`),
      );
      return !!media;
    })
    .toBe(true);

  // A tabId the page names is overridden by its own tab.
  const job = await bridge<Job>(page, 'downloads.start', {
    mediaId: media?.id,
    method: 'parallel',
    tabId: tabId + 999,
  });
  expect((await finished(context, extensionId, job.id)).state).toBe('done');

  const log = await bridge<{ type: string; detail?: string }[]>(page, 'library.diagnostics', {
    limit: 200,
  });
  expect(log.some((e) => e.detail === 'downloads.start')).toBe(true);

  await expect(bridge(page, 'no.such')).rejects.toThrow(/no capability/);
  await page.close();
});
