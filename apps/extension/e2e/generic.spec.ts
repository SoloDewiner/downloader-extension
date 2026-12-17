/// <reference types="chrome" />
// Plan 063 (owner msg 023: sites never analysed must still work): what a page names itself is
// found even at URLs that look like nothing (og:video with its type, JSON-LD VideoObject).
import type { Job, Media } from '@downloader-extension/core';
import { expect, fixtureState, shoot, test } from './fixtures.ts';
import { call, expectProbes, finished, tabIdOf } from './helpers.ts';

test('og:video and JSON-LD contentUrl without a media extension are found and download', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('x-named'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  let list: Media[] = [];
  await expect
    .poll(
      async () => {
        list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        // Plan 098: og:video and JSON-LD name the same bytes here — one video, both addresses.
        return list.map((m) => m.sources.map((s) => s.url.replace(/^.*\/d2\//, '')).sort());
      },
      { timeout: 10_000 },
    )
    .toEqual([['blob', 'watch.php?id=7']]);
  const ld = list[0] as Media;
  expect(ld.title).toBe('Named in JSON-LD');
  expect(ld.thumbnail).toMatch(/share\.jpg$/);
  const job = await call<Job>(context, extensionId, 'downloads.start', { tabId, mediaId: ld.id });
  const done = await finished(context, extensionId, job.id);
  await expectProbes(done, {
    kind: 'file',
    duration: 20,
    streams: [
      { type: 'video', codec: 'h264', width: 1280, height: 720 },
      { type: 'audio', codec: 'aac' },
    ],
  });
});

test('a stream only named in the player API answer is one titled card and downloads', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('x-api'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  let list: Media[] = [];
  await expect
    .poll(
      async () => {
        list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        return list.map((m) => `${m.kind} ${m.renditions.length}`);
      },
      { timeout: 10_000 },
    )
    .toEqual(['hls 3']);
  // The dead address and the subtitle playlist made no card; the title is the API's.
  const media = list[0] as Media;
  expect(media.title).toBe('Named by the player API');
  expect(media.sources[0]?.url).toMatch(/d4\/master\.m3u8$/);
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
  });
  const done = await finished(context, extensionId, job.id);
  expect(done.state, done.error).toBe('done');

  // The page moves on in-app to another video: the first one is the page before's.
  await page.evaluate(() => (window as unknown as { next: () => Promise<string> }).next());
  await expect
    .poll(
      async () => {
        list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        return list.map((m) => `${/d\d/.exec(m.sources[0]?.url ?? '')?.[0]} ${!!m.earlier}`);
      },
      { timeout: 10_000 },
    )
    .toEqual(['d4 true', 'd5 false']);
});

// Plan 028 (Virasty): a feed's videos are unplayed elements at addresses that say nothing; each
// card is named by its own post and carries its size before anything plays.
test('videos in a feed are each named by their own post and sized', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('x-feed'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  let list: Media[] = [];
  await expect
    .poll(
      async () => {
        list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        return list
          .map((m) => `${m.title} | ${(m.sources[0]?.size ?? 0) > 0} ${m.sources[0]?.container}`)
          .sort();
      },
      { timeout: 10_000 },
    )
    .toEqual([
      'The crowd at the square tonight, filmed from the roof | true mp4',
      'Why the price of oil moved this week | true mp4',
      'چرا قیمت نفت این هفته بالا می\u200cرود | true mp4',
    ]);
  const first = list.find((m) => m.title?.startsWith('The crowd')) as Media;
  expect(first.thumbnail).toMatch(/share\.jpg$/);
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: first.id,
  });
  const done = await finished(context, extensionId, job.id);
  expect(done.filename).toBe('The crowd at the square tonight, filmed from the roof.mp4');
  await expectProbes(done, {
    kind: 'file',
    duration: 20,
    streams: [
      { type: 'video', codec: 'h264', width: 1280, height: 720 },
      { type: 'audio', codec: 'aac' },
    ],
  });
  // A Persian title with a zero-width joiner: when Chrome refuses the name, the words stay.
  const fa = list.find((m) => m.title?.startsWith('چرا')) as Media;
  const job2 = await call<Job>(context, extensionId, 'downloads.start', { tabId, mediaId: fa.id });
  const done2 = await finished(context, extensionId, job2.id);
  console.log(`feed: Persian title saved as "${done2.filename}" ${done2.note ?? ''}`);
  expect(done2.filename.replace('\u200c', '')).toBe('چرا قیمت نفت این هفته بالا میرود.mp4');
});

// Plan 063: player families that keep their source in a config (Flowplayer, Clappr, Plyr) are
// found without anything playing, and the stream's qualities are read.
test('Flowplayer, Clappr and Plyr configs are found before anything plays', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('x-players'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  let list: Media[] = [];
  await expect
    .poll(
      async () => {
        list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        return list
          .map(
            (m) =>
              `${m.kind} ${(m.sources[0]?.url ?? '').replace(/^.*\/(?=d\d)/, '')} ${m.renditions.length > 1}`,
          )
          .sort();
      },
      { timeout: 10_000 },
    )
    .toEqual(['file d1/video.mp4 false', 'file d1/video.webm false', 'hls d4/master.m3u8 true']);
  expect(await page.locator('video').count()).toBe(0);
  const hls = list.find((m) => m.kind === 'hls') as Media;
  const job = await call<Job>(context, extensionId, 'downloads.start', { tabId, mediaId: hls.id });
  const done = await finished(context, extensionId, job.id);
  expect(done.state, done.error).toBe('done');
});

// Plan 063: a player inside a cross-origin frame belongs to the page the user is on — its card
// is named by the top page, and the download passes the frame's own Referer check.
test('a video in a cross-origin frame is named by the top page and downloads', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('d20', ['referer']));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  let framed: Media | undefined;
  await expect
    .poll(
      async () => {
        const list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        framed = list.find((m) => m.frames.length > 0 && !m.frames.includes(0));
        return !!framed;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  const top = await page.title();
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: framed?.id,
  });
  const done = await finished(context, extensionId, job.id);
  console.log(`framed: ${done.state} ${done.method} "${done.filename}" (top page "${top}")`);
  expect(done.state, done.error).toBe('done');
  expect(done.filename).toContain(top.slice(0, 12));
  expect(done.filename).not.toContain('cross-origin frame');
  await expectProbes(done, {
    kind: 'file',
    duration: 20,
    streams: [
      { type: 'video', codec: 'h264', width: 1280, height: 720 },
      { type: 'audio', codec: 'aac' },
    ],
  });
});

// Plan 098 (commons.wikimedia.org): a <video> whose <source>s are sizes of one film is one card
// with those qualities, each with its size; a link to a web page named like a film is no video.
test('one film in several source sizes is one card with qualities; a page link is not a video', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('x-sources'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  const list = () => call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
  await expect
    .poll(async () => {
      const l = await list();
      return l.length === 1
        ? (l[0]?.renditions ?? []).map((r) => `${r.height}:${r.size ? 'sized' : '?'}`).join(',')
        : `${l.length} media`;
    })
    .toBe('720:sized,360:sized');
  const [media] = await list();
  const low = media?.renditions.find((r) => r.height === 360);
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media?.id,
    renditionId: low?.id,
  });
  expect(job.filename).toContain('[360p]');
  const done = await finished(context, extensionId, job.id);
  expect(done.state, done.error).toBe('done');
});

// Plan 063: "Scan again" — a video the page named in a way the watcher does not follow is found
// when the popup's button asks every frame to read the page anew.
test('Scan again finds what the page watcher missed', async ({
  context,
  serviceWorker,
  extensionId,
  fixtures,
}) => {
  const page = await context.newPage();
  await page.goto(fixtures.page('x-late'));
  await fixtureState(page);
  const tabId = await tabIdOf(serviceWorker, page);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
  await expect(popup.getByText('Nothing found on this page yet')).toBeVisible();
  await shoot(popup, 'popup-empty-scan-again');
  await page.evaluate(() => (window as unknown as { late: () => void }).late());
  await page.waitForTimeout(1200);
  expect(await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId })).toEqual([]);
  await popup.getByTestId('rescan').click();
  await expect(popup.getByTestId('media-card')).toHaveCount(1);
  // The capability itself answers with what the tab lists now.
  expect(await call(context, extensionId, 'detection.rescan', { tabId })).toEqual({ media: 1 });
  // Plan 094: with a card on show the same scan is a small button in the header. A second
  // video named the same unwatched way is found by it.
  await expect(popup.getByTestId('rescan')).toHaveCount(0);
  await expect(popup.getByTestId('rescan-header')).toBeVisible();
  await page.evaluate(() => (window as unknown as { late: (n?: number) => void }).late(2));
  await page.waitForTimeout(1200);
  await popup.getByTestId('rescan-header').click();
  await expect(popup.getByTestId('media-card')).toHaveCount(2);
  await shoot(popup, 'popup-header-scan-again');
  await popup.close();
});
