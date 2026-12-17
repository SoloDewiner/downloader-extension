/// <reference types="chrome" />
// Real-site smoke, not part of the routine suite (DLEXT_REAL=1, on `main` only; headless,
// read-only, one short public video — learnings/001). Plans 015/030: YouTube in every mode.

import type { Job, Media } from '@downloader-extension/core';
import { probe } from '@downloader-extension/fixtures';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { expect, shoot, test } from './fixtures.ts';
import { call, finished, popupIntact, tabIdOf } from './helpers.ts';
import { expectClean } from './verify.ts';

test.skip(!process.env.DLEXT_REAL, 'set DLEXT_REAL=1 (runs on main only)');

/** Plan 074: the three-layer check after a real download, evidence named by the test. */
async function realClean(
  context: BrowserContext,
  extensionId: string,
  serviceWorker: Worker,
  jobIds: string[],
  since: number,
  allowReload = false,
): Promise<void> {
  const name = `real-${test
    .info()
    .title.replace(/[^a-z0-9]+/gi, '-')
    .slice(0, 60)}`;
  const r = await expectClean({
    context,
    extensionId,
    serviceWorker,
    name,
    jobIds,
    since,
    allowReload,
  });
  console.log(`VERIFY ${name}: ${JSON.stringify(r.files)} | chrome ${JSON.stringify(r.chrome)}`);
}

const ZOO = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

async function youtube(
  context: BrowserContext,
  extensionId: string,
  sw: Worker,
  url = ZOO,
): Promise<{ page: Page; tabId: number; media: Media }> {
  const page = await context.newPage();
  // Armed before navigating (rules/web.md 0-1a): what the page said, for a detection timeout.
  const seen: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning')
      seen.push(`${m.type()}: ${m.text().slice(0, 300)}`);
  });
  page.on('pageerror', (e) => seen.push(`pageerror: ${e.message.slice(0, 300)}`));
  page.on('requestfailed', (r) =>
    seen.push(`requestfailed: ${r.url().slice(0, 160)} ${r.failure()?.errorText ?? ''}`),
  );
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) seen.push(`navigated: ${f.url().slice(0, 200)}`);
  });
  // Headless Chrome announces itself; present as the desktop Chrome it is.
  const cdp = await context.newCDPSession(page);
  const ua = (await cdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome');
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US' });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const tabId = await tabIdOf(sw, page);
  let media: Media | undefined;
  let all: Media[] = [];
  await expect
    .poll(
      async () => {
        all = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        media = all.find((m) => m.site?.name === 'youtube');
        return media?.renditions.length ?? 0;
      },
      { timeout: 45_000 },
    )
    .toBeGreaterThan(0)
    .catch(async (e) => {
      // Plan 037: say what the page showed when the extractor saw nothing.
      const name = `real-youtube-timeout-${Date.now()}`;
      await shoot(page, name).catch(() => {});
      const state = await page
        .evaluate(() => {
          // biome-ignore lint/suspicious/noExplicitAny: page globals
          const w = window as any;
          const player = document.querySelector('#movie_player') as any;
          const r = w.ytInitialPlayerResponse;
          return {
            url: location.href,
            title: document.title,
            ready: document.readyState,
            player: !!player,
            playerState: player?.getPlayerState?.(),
            video: !!document.querySelector('video'),
            ytcfg: !!w.ytcfg?.get?.('INNERTUBE_API_KEY'),
            response: r
              ? {
                  status: r.playabilityStatus?.status,
                  reason: r.playabilityStatus?.reason,
                  formats: r.streamingData?.adaptiveFormats?.length ?? 0,
                  videoId: r.videoDetails?.videoId,
                }
              : null,
            text: document.body?.innerText.replace(/\s+/g, ' ').slice(0, 400),
          };
        })
        .catch((x) => `evaluate failed: ${x}`);
      console.log(`youtube timeout: screenshot ${name}.png`);
      console.log(`youtube timeout: page ${JSON.stringify(state)}`);
      console.log(
        `youtube timeout: media ${JSON.stringify(all.map((m) => ({ kind: m.kind, site: m.site?.name, renditions: m.renditions.length, via: m.sources.flatMap((x) => x.evidence.map((v) => v.via)) })))}`,
      );
      console.log(`youtube timeout: seen ${JSON.stringify(seen.slice(-40))}`);
      throw e;
    });
  return { page, tabId, media: media as Media };
}

const CASES: [string, Record<string, unknown>, (types: string[]) => void][] = [
  ['best quality, auto route', {}, (t) => expect(t).toEqual(['audio', 'video'])],
  ['audio only', { audioOnly: true }, (t) => expect(t).toEqual(['audio'])],
  ['video only', { videoOnly: true }, (t) => expect(t).toEqual(['video'])],
  ['forced recording', { route: 'record' }, (t) => expect(t).toEqual(['audio', 'video'])],
  // Plan 081: YouTube's own stream protocol, no ANDROID_VR first.
  ['SABR route', { route: 'sabr' }, (t) => expect(t).toEqual(['audio', 'video'])],
  ['SABR audio only', { route: 'sabr', audioOnly: true }, (t) => expect(t).toEqual(['audio'])],
];

for (const [name, input, check] of CASES) {
  test(`YouTube: ${name}`, async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(180_000);
    const { tabId, media } = await youtube(context, extensionId, serviceWorker);
    expect(media.title).toBe('Me at the zoo');
    console.log(
      `youtube: ${media.renditions.map((r) => `${r.height}p:${r.codecs}`).join(' ')} | ${media.tracks
        .filter((x) => x.type === 'audio')
        .map((x) => x.name)
        .join(' | ')}`,
    );
    const since = Date.now();
    const job = await call<Job>(context, extensionId, 'downloads.start', {
      tabId,
      mediaId: media.id,
      ...input,
    });
    const done = await finished(context, extensionId, job.id, 150_000);

    await realClean(context, extensionId, serviceWorker, [job.id], since, done.method === 'record');
    console.log(
      `youtube ${name}: ${done.method} ${done.state} ${done.error ?? ''} | ${done.note ?? ''} → ${done.filename}`,
    );
    expect(done.state, done.error).toBe('done');
    if (input.route === 'sabr') {
      expect(done.method).not.toBe('record');
      expect(done.note ?? '').toContain('SABR');
    }
    const info = await probe(done.path ?? '');
    console.log(`youtube ${name}: ${JSON.stringify(info)}`);
    check(info.streams.map((s) => s.type).sort());
    expect(info.duration).toBeGreaterThan(17);
    expect(info.duration).toBeLessThan(21);
    const height = info.streams.find((s) => s.type === 'video')?.height;
    if (height) expect(done.filename).toContain(`[${height}p]`);
  });
}

test('YouTube: exact formats — VP9 video + stable-volume Opus audio', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(180_000);
  const { tabId, media } = await youtube(context, extensionId, serviceWorker);
  const video = media.renditions.find((r) => r.codecs === 'vp9');
  const audio = media.tracks.find(
    (t) => t.type === 'audio' && /Opus/.test(t.name ?? '') && /stable volume/.test(t.name ?? ''),
  );
  expect(video && audio).toBeTruthy();
  const since = Date.now();
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
    renditionId: video?.id,
    audioTrackId: audio?.id,
  });
  const done = await finished(context, extensionId, job.id, 150_000);

  await realClean(context, extensionId, serviceWorker, [job.id], since, done.method === 'record');
  console.log(
    `youtube exact: ${done.method} ${done.state} ${done.error ?? ''} | ${done.note ?? ''} → ${done.filename}`,
  );
  expect(done.state, done.error).toBe('done');
  expect(done.method).toBe('parallel');
  expect(done.filename).toMatch(/\.webm$/);
  const info = await probe(done.path ?? '');
  expect(info.streams.map((s) => `${s.type}:${s.codec}`).sort()).toEqual([
    'audio:opus',
    'video:vp9',
  ]);
});

// Plan 054: "Automatic" keeps Opus as Opus — the file name says so, as the popup's button does.
test('YouTube: audio only from an Opus track is saved as .opus', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(180_000);
  const { tabId, media } = await youtube(context, extensionId, serviceWorker);
  const opus = media.tracks.find(
    (t) => t.type === 'audio' && /opus/.test(t.codecs ?? '') && !/stable volume/.test(t.name ?? ''),
  );
  expect(opus).toBeTruthy();
  const since = Date.now();
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
    audioTrackId: opus?.id,
    audioOnly: true,
  });
  const done = await finished(context, extensionId, job.id, 150_000);

  await realClean(context, extensionId, serviceWorker, [job.id], since, done.method === 'record');
  console.log(`youtube opus audio: ${done.method} ${done.state} → ${done.filename}`);
  expect(done.state, done.error).toBe('done');
  const info = await probe(done.path ?? '');
  expect(info.streams.map((s) => `${s.type}:${s.codec}`)).toEqual(['audio:opus']);
  expect(done.filename).toMatch(/\.opus$/);
});

// Plan 054: the real popup, walked on the owner's own msg-018 video (many dubbed sound tracks)
// with his exact clicks, then every choice, a reopen, and an audio-only download.
const HIS = 'https://www.youtube.com/watch?v=y9qrEhoeMR8';

test('YouTube popup: his video, every choice clicked, audio only saved', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(420_000);
  const { page, tabId, media } = await youtube(context, extensionId, serviceWorker, HIS);
  const walkStart = Date.now();
  const audios = media.tracks.filter((t) => t.type === 'audio');
  console.log(
    `real-yt: "${media.title}" ${media.renditions.length} qualities, ${audios.length} sound tracks`,
  );
  console.log(
    `real-yt: ${new Set(audios.map((t) => t.id)).size} distinct track ids; first: ${audios
      .slice(0, 4)
      .map((t) => `${t.name} ${t.uri}`)
      .join(' | ')}`,
  );
  const errors: string[] = [];
  const open = async () => {
    const p = await context.newPage();
    p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 200)}`);
    });
    await p.setViewportSize({ width: 420, height: 600 });
    await p.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
    return p;
  };
  let popup = await open();
  let n = 0;
  const step = async (name: string) => {
    await popup.waitForTimeout(300);
    await shoot(popup, `real-yt-${String(++n).padStart(2, '0')}-${name}`);
    await popupIntact(popup, `(real-yt: ${name})`);
  };
  let card = popup
    .getByTestId('media-card')
    .filter({ hasText: /YOUTUBE|YouTube/i })
    .first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await step('open');
  await card.getByTestId('expand').click();
  await step('options');
  // His steps (msg 018): Audio only → Save as Automatic → the first track → an Arabic one.
  await card.getByText('Audio only', { exact: true }).click();
  await card.getByText('Automatic', { exact: true }).first().click();
  await step('audio-only');
  const radios = card.locator('input[name$="-audio"]');
  const tracks = card.locator('label:has(input[name$="-audio"])');
  await tracks.first().click();
  await step('first-track');
  const more = card.getByRole('button', { name: /^All \d+ sound tracks/ });
  if (await more.count()) {
    await more.click();
    await step('all-tracks');
  }
  const arabic = tracks.filter({ hasText: /Arabic/ }).first();
  if (await arabic.count()) {
    await arabic.click();
    await expect(arabic.getByRole('radio')).toBeChecked();
    // One sound track chosen, never several (dubs share an itag — plan 054).
    await expect(card.locator('input[name$="-audio"]:checked')).toHaveCount(1);
    await step('arabic');
  }
  const count = await tracks.count();
  for (let i = 0; i < count; i++) {
    const row = tracks.nth(i);
    if (!(await row.isVisible())) continue;
    await row.click();
    await popupIntact(popup, `(real-yt: sound track ${i + 1} of ${count})`);
    const ok = await expect(row.getByRole('radio'))
      .toBeChecked({ timeout: 3000 })
      .then(() => true)
      .catch(() => false);
    if (!ok) {
      await shoot(popup, `real-yt-miss-${i + 1}`);
      const chosen = await card
        .locator('label:has(input[name$="-audio"]:checked)')
        .allTextContents();
      console.log(
        `real-yt: clicked row ${i + 1} "${await row.textContent()}" but chosen is ${JSON.stringify(chosen)}`,
      );
    }
    await expect(row.getByRole('radio')).toBeChecked();
    await expect(card.locator('input[name$="-audio"]:checked')).toHaveCount(1);
  }
  await step('every-track-clicked');
  for (const label of ['MP3', 'Opus', 'M4A', 'Automatic']) {
    const el = card.getByText(label, { exact: true });
    if (await el.count()) await el.first().click();
    await popupIntact(popup, `(real-yt: ${label})`);
  }
  await card.getByText('Video only', { exact: true }).click();
  for (const label of ['MKV', 'WebM', 'MP4', 'Automatic']) {
    const el = card.getByText(label, { exact: true });
    if (await el.count()) await el.first().click();
    await popupIntact(popup, `(real-yt: ${label})`);
  }
  const rows = card.locator('label:has(input[type="radio"]), label:has(input[type="checkbox"])');
  const all = await rows.count();
  for (let i = 0; i < all; i++) {
    const row = rows.nth(i);
    if (!(await row.isVisible())) continue;
    await row.click();
    await popupIntact(popup, `(real-yt: choice row ${i + 1} of ${all})`);
  }
  await step('every-choice-clicked');
  // Back to what he did: Audio only, the first (original) track.
  await card.getByText('Audio only', { exact: true }).click();
  await card.getByText('Automatic', { exact: true }).first().click();
  await tracks.first().click();
  const picked =
    (await radios.first().getAttribute('aria-label')) ?? (await tracks.first().textContent());
  await step('audio-original');
  await popup.waitForTimeout(300);
  await popup.close();
  popup = await open();
  card = popup
    .getByTestId('media-card')
    .filter({ hasText: /YOUTUBE|YouTube/i })
    .first();
  await expect(card.getByTestId('expand')).toHaveAttribute('aria-expanded', 'true');
  await expect(
    card
      .getByRole('radio', { name: 'Audio only' })
      .or(card.getByText('Audio only', { exact: true }))
      .first(),
  ).toBeVisible();
  await step('reopened');
  const confirm = card.getByTestId('confirm');
  await expect(confirm).toBeInViewport();
  console.log(`real-yt: confirm reads "${await confirm.textContent()}" after picking ${picked}`);
  await confirm.click();
  const strip = card.getByTestId('job-strip');
  await expect(strip).toBeVisible({ timeout: 30_000 });
  await expect(strip).toBeInViewport();
  await step('started');
  // Plan 081: fetched over YouTube's stream (SABR) when the direct URL is refused — no
  // recording, so no reload, no ad to wait out, no Stop button; the popup keeps its card.
  for (let i = 0; i < 6; i++) {
    await expect(popup.getByText('Nothing found on this page yet')).toHaveCount(0);
    await expect(popup.getByTestId('job-strip')).toHaveCount(1);
    await popup.waitForTimeout(500);
  }
  await expect(strip.getByRole('button', { name: 'Stop & save' })).toHaveCount(0);
  await expect(strip).toContainText(/Saved|Retry/, { timeout: 300_000 });
  await step('ended');
  await expect(strip).toContainText('Saved');
  let jobs = await call<Job[]>(context, extensionId, 'downloads.list', {});
  const mine = () => jobs.filter((j) => j.tabId === tabId).at(-1);
  console.log(`real-yt: ${mine()?.method} ${mine()?.state} | ${mine()?.note ?? ''}`);
  expect(mine()?.method).not.toBe('record');
  await realClean(context, extensionId, serviceWorker, [mine()?.id ?? ''], walkStart);
  jobs = await call<Job[]>(context, extensionId, 'downloads.list', {});
  const job = mine();
  console.log(`real-yt: ${job?.method} ${job?.state} → ${job?.filename} | ${job?.note ?? ''}`);
  const info = await probe(job?.path ?? '');
  console.log(`real-yt: ${JSON.stringify(info)}`);
  expect(info.streams.map((s) => s.type)).toEqual(['audio']);
  expect(info.duration).toBeGreaterThan(15);
  console.log(`real-yt: errors ${JSON.stringify(errors)}`);
  expect(errors).toEqual([]);
  await page.close();
});

// Plan 054 probe (DLEXT_PROBE=1): what YouTube answers for this video's direct audio URL, by
// range size and credentials — the walk got HTTP 403 after the 1-byte check passed.
test('YouTube probe: direct URL answers by range', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.skip(!process.env.DLEXT_PROBE, 'set DLEXT_PROBE=1');
  test.setTimeout(180_000);
  const { tabId, media } = await youtube(context, extensionId, serviceWorker, HIS);
  const out = await serviceWorker.evaluate(
    async ({ tabId, videoId }) => {
      const r = (await chrome.tabs.sendMessage(
        tabId,
        { resolve: { id: 'probe', site: 'youtube', videoId } },
        { frameId: 0 },
      )) as {
        formats?: {
          itag: number;
          url: string;
          mimeType: string;
          contentLength?: number;
          audioTrack?: string;
          drc?: boolean;
          vb?: boolean;
        }[];
        error?: string;
      };
      const fs = r.formats ?? [];
      const summary = fs.map(
        (f) =>
          `${f.itag}${f.drc ? ':drc' : ''}${f.vb ? ':vb' : ''}@${f.audioTrack ?? '-'} ${f.contentLength ?? '?'}`,
      );
      const pick =
        fs.find((f) => f.itag === 251 && !f.drc && !f.vb) ??
        fs.find((f) => f.mimeType.startsWith('audio/'));
      const tries: string[] = [];
      if (pick) {
        const len = pick.contentLength ?? 0;
        for (const [label, init] of [
          ['0-0', { headers: { Range: 'bytes=0-0' } }],
          ['0-1MB', { headers: { Range: 'bytes=0-1048575' } }],
          ['1MB-2MB', { headers: { Range: 'bytes=1048576-2097151' } }],
          ['0-6MB', { headers: { Range: 'bytes=0-6291455' } }],
          ['0-6MB creds', { headers: { Range: 'bytes=0-6291455' }, credentials: 'include' }],
          ['last 1MB', { headers: { Range: `bytes=${len - 1048576}-${len - 1}` } }],
          ['url&range 0-6MB', { url: `${pick.url}&range=0-6291455` }],
        ] as [string, RequestInit & { url?: string }][]) {
          try {
            const res = await fetch(init.url ?? pick.url, init);
            const body = await res.arrayBuffer();
            tries.push(`${label}: ${res.status} ${body.byteLength}B`);
          } catch (e) {
            tries.push(`${label}: threw ${String(e)}`);
          }
        }
      }
      return {
        error: r.error,
        summary,
        pick: pick && `${pick.itag} ${pick.url.slice(0, 120)}`,
        tries,
      };
    },
    { tabId, videoId: media.site?.id ?? '' },
  );
  console.log(`yt-probe: ${JSON.stringify(out, null, 1)}`);
});

// Captions: YouTube serves them empty to this headless server (no player token), so here we
// only check that an empty answer is reported, not saved. Real captions: owner's manual check.
test('YouTube: captions that come back empty are reported, not saved', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(180_000);
  const { tabId, media } = await youtube(context, extensionId, serviceWorker);
  const subs = media.tracks.filter((t) => t.type === 'subtitle' && t.lang === 'en');
  expect(subs.length).toBeGreaterThan(0);
  const since = Date.now();
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
    subtitleTrackIds: subs.map((t) => t.id),
  });
  const done = await finished(context, extensionId, job.id, 150_000);

  await realClean(context, extensionId, serviceWorker, [job.id], since, done.method === 'record');
  console.log(
    `youtube captions: ${done.state} | ${done.note ?? ''} | extras ${JSON.stringify(done.extras ?? [])}`,
  );
  expect(done.state, done.error).toBe('done');
  if (!done.extras?.length) expect(done.note).toContain('subtitles not available');
});

// Plan 031: animeheaven.me — an episode page (reached like a visitor: home → series → episode).
test('animeheaven: the playing episode is one video, named by the episode, and downloads', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(240_000);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const ua = (await cdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome');
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US' });
  await page.goto('https://animeheaven.me/', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  const series = await page.$$eval(
    'a[href*="anime.php"]',
    (as) => (as[0] as HTMLAnchorElement | undefined)?.href,
  );
  await page.goto(series ?? '', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.locator('a[href*="gate.php"]').first().click();
  await page.waitForURL(/gate\.php/, { timeout: 60_000 });
  const heading = (await page.locator('h1').first().textContent())?.trim();
  const tabId = await tabIdOf(serviceWorker, page);
  let list: Media[] = [];
  await expect
    .poll(
      async () => {
        list = (await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId })).filter(
          (m) => m.kind === 'file',
        );
        return list.length;
      },
      { timeout: 45_000 },
    )
    .toBeGreaterThan(0);
  console.log(
    `anime: "${heading}" → ${list.length} media; ${list.map((m) => m.sources.map((x) => `${x.url.slice(8, 120)} [${x.evidence.map((e) => e.via).join('/')}]`).join(' + ')).join(' || ')}`,
  );
  expect(list).toHaveLength(1);
  const since = Date.now();
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: list[0]?.id,
  });
  console.log(`anime: filename ${job.filename}`);
  expect(job.filename).toContain(heading?.slice(0, 20) ?? '???');
  const done = await finished(context, extensionId, job.id, 200_000);

  await realClean(context, extensionId, serviceWorker, [job.id], since, done.method === 'record');
  console.log(`anime: ${done.state} ${done.method} ${done.error ?? ''} | ${done.note ?? ''}`);
  expect(done.state, done.error).toBe('done');
  const info = await probe(done.path ?? '');
  console.log(`anime: ${JSON.stringify(info)}`);
  expect(info.streams.map((s) => s.type).sort()).toEqual(['audio', 'video']);
  expect(info.duration).toBeGreaterThan(60);
});

// Plan 032: a YouTube link, never opened by the user — found in a background tab and saved.
test('YouTube by link: found in a background tab, downloaded, tab closed', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(180_000);
  // The background tab must look like desktop Chrome too: override the UA for new targets.
  const cdp = await context.newCDPSession(context.pages()[0] ?? (await context.newPage()));
  const ua = (await cdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome');
  context.on('page', (p) => {
    void context
      .newCDPSession(p)
      .then((s) =>
        s.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US' }),
      );
  });
  const { tabId } = await call<{ tabId: number }>(context, extensionId, 'detection.openLink', {
    url: ZOO,
  });
  let media: Media | undefined;
  await expect
    .poll(
      async () => {
        media = (await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId })).find(
          (m) => m.site?.name === 'youtube',
        );
        return media?.renditions.length ?? 0;
      },
      { timeout: 45_000 },
    )
    .toBeGreaterThan(0);
  const since = Date.now();
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media?.id,
  });
  const done = await finished(context, extensionId, job.id, 150_000);

  await realClean(context, extensionId, serviceWorker, [job.id], since, done.method === 'record');
  console.log(
    `youtube by link: ${done.method} ${done.state} ${done.error ?? ''} → ${done.filename}`,
  );
  expect(done.state, done.error).toBe('done');
  await expect
    .poll(
      () =>
        serviceWorker.evaluate(
          async (id) => (await chrome.tabs.query({})).some((x) => x.id === id),
          tabId,
        ),
      { timeout: 10_000 },
    )
    .toBe(false);
});

// Plan 028: Instagram, logged out — public reels from the @instagram account. One with sound;
// one Instagram serves without it (`has_audio: false`: licensed music) — saved as picture only.
const REELS: [string, string[]][] = [
  ['Dd6t2AbOPt_', ['audio', 'video']],
  ['Dd9RyBWBVih', ['video']],
];
for (const [code, streams] of REELS)
  test(`Instagram: reel ${code} is one DASH video, titled by its caption, saved with ${streams.join(' + ')}`, async ({
    context,
    extensionId,
    serviceWorker,
  }) => {
    test.setTimeout(180_000);
    const page = await context.newPage();
    const seen: string[] = [];
    page.on('pageerror', (e) => seen.push(`pageerror: ${e.message.slice(0, 200)}`));
    const cdp = await context.newCDPSession(page);
    const ua = (await cdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome');
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US' });
    await page.goto(`https://www.instagram.com/reel/${code}/`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    const tabId = await tabIdOf(serviceWorker, page);
    let all: Media[] = [];
    let reel: Media | undefined;
    await expect
      .poll(
        async () => {
          all = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
          reel = all.find((m) => m.kind === 'dash');
          return reel?.renditions.length ?? 0;
        },
        { timeout: 45_000 },
      )
      .toBeGreaterThan(0)
      .finally(() => shoot(page, `real-instagram-${code}`).catch(() => {}));
    console.log(
      `instagram: ${JSON.stringify(all.map((m) => ({ kind: m.kind, title: m.title, renditions: m.renditions.map((r) => `${r.height}p`), audio: m.tracks.filter((t) => t.type === 'audio').length, dur: m.duration, sources: m.sources.length })))}`,
    );
    console.log(`instagram trouble: ${JSON.stringify(seen.slice(-10))}`);

    expect(reel?.title).toBeTruthy();
    expect(reel?.title).not.toBe('Instagram');
    // The title is THIS post's caption: the page shows it beside the video.
    const shown = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
    expect(shown).toContain(
      (reel?.title ?? '').replace(/…$/, '').replace(/\s+/g, ' ').slice(0, 24).trim(),
    );
    // The popup a person opens on it: one card, this post's title, Audio only only with sound.
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 420, height: 600 });
    await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
    const card = popup.getByTestId('media-card');
    await popup.waitForTimeout(1500);
    const now = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
    console.log(
      `instagram at popup: ${JSON.stringify(now.map((m) => ({ kind: m.kind, title: m.title, size: m.sources[0]?.size, url: m.sources[0]?.url.slice(0, 120), via: m.sources.flatMap((x) => x.evidence.map((e) => e.via)) })))}`,
    );
    const mpdText = decodeURIComponent((reel?.sources[0]?.url ?? '').replace(/^data:[^,]*,/, ''));
    console.log(
      `instagram baseurls: ${JSON.stringify([...mpdText.matchAll(/<BaseURL>([^<]*)<\/BaseURL>/g)].map((m) => (m[1] ?? '').replace(/&amp;/g, '&').slice(0, 130)))}`,
    );
    await expect(card).toHaveCount(1, { timeout: 20_000 });
    await expect(card).toContainText((reel?.title ?? '').slice(0, 16));
    await card.getByTestId('expand').click();
    await popup.waitForTimeout(400);
    await shoot(popup, `real-instagram-popup-${code}`);
    // Plan 071: the whole quality list, as a person scrolling it reads it.
    await popup
      .getByText('Quality · pick one')
      .evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await popup.waitForTimeout(300);
    await shoot(popup, `real-instagram-popup-qualities-${code}`);
    console.log(
      `instagram qualities: ${(await card.innerText())
        .replace(/\s+/g, ' ')
        .replace(/^.*Quality · pick one/, '')
        .slice(0, 500)}`,
    );
    await expect(card.getByText('Audio only', { exact: true })).toHaveCount(
      streams.includes('audio') ? 1 : 0,
    );
    await popup.close();
    const since = Date.now();
    const job = await call<Job>(context, extensionId, 'downloads.start', {
      tabId,
      mediaId: reel?.id,
    });
    const done = await finished(context, extensionId, job.id, 150_000);

    await realClean(context, extensionId, serviceWorker, [job.id], since, done.method === 'record');
    console.log(`instagram: ${done.method} ${done.state} ${done.error ?? ''} → ${done.filename}`);
    expect(done.state, done.error).toBe('done');
    const info = await probe(done.path ?? '');
    console.log(`instagram: ${JSON.stringify(info)}`);
    expect(info.streams.map((s) => s.type).sort()).toEqual(streams);
    expect(Math.abs(info.duration - (reel?.duration ?? 0))).toBeLessThan(1.5);
    // Named by the short side, as Instagram itself does: a 720×1280 reel is [720p].
    const v = info.streams.find((s) => s.type === 'video');
    if (v?.width && v.height) expect(done.filename).toContain(`[${Math.min(v.width, v.height)}p]`);
    // Only the reel itself is offered: its partial MP4 reads and player stream fold into it.
    const left = all.filter((m) => m.kind !== 'dash');
    console.log(`instagram: other entries ${left.length}`);
  });

// Plan 062: Pinterest, logged out — an image pin is listed once at its original size, titled
// by the pin, and saves as the picture itself.
test('Pinterest: image pin 10696117852183541 is one original-size image, titled, saved', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(120_000);
  const page = await context.newPage();
  const seen: string[] = [];
  page.on('pageerror', (e) => seen.push(`pageerror: ${e.message.slice(0, 200)}`));
  const cdp = await context.newCDPSession(page);
  const ua = (await cdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome');
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US' });
  await page.goto('https://www.pinterest.com/pin/10696117852183541/', {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  });
  const tabId = await tabIdOf(serviceWorker, page);
  let all: Media[] = [];
  let pin: Media | undefined;
  await expect
    .poll(
      async () => {
        all = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        pin = all.find(
          (m) => m.content === 'image' && /pinimg\.com\/originals\//.test(m.sources[0]?.url ?? ''),
        );
        return !!pin;
      },
      { timeout: 30_000 },
    )
    .toBe(true)
    .finally(() => shoot(page, 'real-pinterest-image').catch(() => {}));
  console.log(
    `pinterest: ${JSON.stringify(all.map((m) => ({ kind: m.kind, content: m.content, title: m.title?.slice(0, 80), url: m.sources[0]?.url.slice(0, 120) })))}`,
  );
  console.log(`pinterest trouble: ${JSON.stringify(seen.slice(-10))}`);
  expect(pin?.title).toMatch(/Taco Pizza/);
  expect(all.filter((m) => m.content === 'image')).toHaveLength(1);
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 420, height: 600 });
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tabId=${tabId}`);
  await expect(popup.getByTestId('media-card').first()).toContainText('Taco Pizza');
  await shoot(popup, 'real-pinterest-popup');
  const since = Date.now();
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: (pin as Media).id,
  });
  const done = await finished(context, extensionId, job.id, 60_000);

  await realClean(context, extensionId, serviceWorker, [job.id], since, done.method === 'record');
  expect(done.state, done.error).toBe('done');
  expect(done.filename).toMatch(/\.(jpg|png|webp)$/);
  const p = await probe(done.path ?? '');
  console.log(`pinterest saved ${done.filename}: ${JSON.stringify(p.streams)}`);
  expect(p.streams[0]?.width ?? 0).toBeGreaterThan(400);
});

// Plan 081: his msg-018 video, which YouTube refuses to ANDROID_VR — now fetched over SABR in
// full, never recorded, never reloaded.
test('YouTube: his refused video downloads over SABR, no recording, no reload', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(600_000);
  const { tabId, media } = await youtube(context, extensionId, serviceWorker, HIS);
  const since = Date.now();
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
  });
  const done = await finished(context, extensionId, job.id, 540_000);
  // Plan 089: what the stream really fetched, per attempt.
  for (const e of await call<{ jobId?: string; type: string; detail?: string }[]>(
    context,
    extensionId,
    'library.diagnostics',
    { limit: 500 },
  ))
    if (e.jobId === job.id && e.type === 'step') console.log(`youtube his step: ${e.detail}`);
  await realClean(context, extensionId, serviceWorker, [job.id], since);
  console.log(
    `youtube his: ${done.method} ${done.state} ${done.error ?? ''} | ${done.note ?? ''} → ${done.filename} ${done.bytes.done} B`,
  );
  expect(done.state, done.error).toBe('done');
  expect(done.method).not.toBe('record');
  const info = await probe(done.path ?? '');
  console.log(`youtube his: ${JSON.stringify(info)}`);
  expect(info.streams.map((s) => s.type).sort()).toEqual(['audio', 'video']);
  if (media.duration) expect(Math.abs(info.duration - media.duration)).toBeLessThan(3);
});

// Plan 080 (msg 065/066): tube sites — the first video on the home page, logged out.
for (const [site, home, link] of [
  ['XVideos', 'https://www.xvideos.com/', 'a[href*="/video."]'],
  ['XNXX', 'https://www.xnxx.com/', 'a[href*="/video-"]'],
] as const)
  test(`${site}: a video page shows its qualities and the best one downloads`, async ({
    context,
    extensionId,
    serviceWorker,
  }) => {
    test.setTimeout(300_000);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const ua = (await cdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome');
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US' });
    await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const href = await page.$$eval(link, (as) =>
      (as as HTMLAnchorElement[]).map((a) => a.href).find((h) => /video/.test(h)),
    );
    expect(href, 'a video link on the home page').toBeTruthy();
    await page.goto(href ?? '', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const tabId = await tabIdOf(serviceWorker, page);
    let list: Media[] = [];
    await expect
      .poll(
        async () => {
          list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
          return list.filter((m) => m.kind === 'hls' || m.kind === 'file').length;
        },
        { timeout: 45_000 },
      )
      .toBeGreaterThan(0)
      .catch(async (e) => {
        await shoot(page, `real-${site}-nothing`);
        throw e;
      });
    await shoot(page, `real-${site}-page`);
    console.log(
      `${site}: ${href} → ${list.length} media: ${list
        .map(
          (m) =>
            `${m.kind} "${m.title ?? ''}" ${m.renditions.map((r) => r.height).join('/')} ${m.sources[0]?.url.slice(8, 90)}`,
        )
        .join(' || ')}`,
    );
    // The main video: the stream with the most qualities, else the largest file.
    const main =
      list
        .filter((m) => m.kind === 'hls')
        .sort((a, b) => b.renditions.length - a.renditions.length)[0] ??
      list
        .filter((m) => m.kind === 'file')
        .sort((a, b) => (b.sources[0]?.size ?? 0) - (a.sources[0]?.size ?? 0))[0];
    expect(main).toBeTruthy();
    const since = Date.now();
    const job = await call<Job>(context, extensionId, 'downloads.start', {
      tabId,
      mediaId: main?.id,
    });
    const done = await finished(context, extensionId, job.id, 240_000);
    await realClean(context, extensionId, serviceWorker, [job.id], since);
    console.log(`${site}: ${done.state} ${done.method} → ${done.filename} ${done.bytes.done} B`);
    expect(done.state, done.error).toBe('done');
    const info = await probe(done.path ?? '');
    expect(info.streams.some((s) => s.type === 'video')).toBe(true);
  });

// Plan 078 (msg 065): TikTok, logged out — a public account's first video.
test('TikTok: a video page is one video, titled, and downloads', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(300_000);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const ua = (await cdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome');
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US' });
  await page.goto('https://www.tiktok.com/@tiktok', {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  });
  await page.waitForTimeout(6000);
  const href = await page.$$eval(
    'a[href*="/video/"]',
    (as) => (as as HTMLAnchorElement[]).map((a) => a.href)[0],
  );
  await shoot(page, 'real-tiktok-profile');
  console.log(`tiktok: first video link ${href}`);
  expect(href, 'a video link on the profile').toBeTruthy();
  await page.goto(href ?? '', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  const tabId = await tabIdOf(serviceWorker, page);
  let list: Media[] = [];
  await expect
    .poll(
      async () => {
        list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        return list.length;
      },
      { timeout: 45_000 },
    )
    .toBeGreaterThan(0)
    .catch(async (e) => {
      await shoot(page, 'real-tiktok-nothing');
      throw e;
    });
  await page.waitForTimeout(3000);
  list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
  await shoot(page, 'real-tiktok-page');
  console.log(
    `tiktok: ${list.length} media: ${list
      .map(
        (m) =>
          `${m.kind} ${m.content ?? ''} "${(m.title ?? '').slice(0, 60)}" ${m.renditions.map((r) => `${r.width}x${r.height}`).join('/')} ${m.sources.length}src ${m.sources[0]?.url.slice(8, 100)} [${m.sources[0]?.evidence.map((e) => e.via).join('/')}]`,
      )
      .join(' || ')}`,
  );
  // One card: the video, titled by its caption (not the page's "TikTok - Make Your Day").
  await expect
    .poll(() => serviceWorker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId))
    .toBe('1')
    .catch(async (e) => {
      const now = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
      console.log(
        `tiktok: badge != 1; now ${now.length}: ${now
          .map(
            (m) =>
              `${m.kind} ${m.content ?? ''} "${(m.title ?? '').slice(0, 30)}" ${m.sources[0]?.size ?? '?'}B ${m.sources[0]?.url.slice(8, 110)} [${m.sources[0]?.evidence.map((x) => x.via).join('/')}]`,
          )
          .join(' || ')}`,
      );
      throw e;
    });
  const videos = list.filter((m) => (m.content ?? 'video') === 'video' && m.kind === 'file');
  const main = videos.find((m) => m.title) ?? (videos[0] as Media);
  expect(main.title ?? '').not.toMatch(/^TikTok - Make Your Day$/);
  expect(main.title, 'the caption').toBeTruthy();
  expect(list.some((m) => m.kind === 'mse')).toBe(false);
  const since = Date.now();
  const job = await call<Job>(context, extensionId, 'downloads.start', { tabId, mediaId: main.id });
  const done = await finished(context, extensionId, job.id, 200_000);
  await realClean(context, extensionId, serviceWorker, [job.id], since);
  console.log(
    `tiktok: ${done.state} ${done.method} ${done.error ?? ''} → ${done.filename} ${done.bytes.done} B`,
  );
  expect(done.state, done.error).toBe('done');
  // Qualities (plan 078): every encode the page lists, each with its real size; the smallest
  // one saved is that file — its size and picture, not the player's.
  console.log(
    `tiktok qualities: ${main.renditions
      .map(
        (r) =>
          `${r.width}x${r.height} ${r.codecs ?? '?'} ${r.bandwidth ?? '?'}bps ${r.size ?? '?'}B`,
      )
      .join(' | ')}`,
  );
  expect(main.renditions.length, 'more than one quality listed').toBeGreaterThan(1);
  const small = main.renditions.filter((r) => /^avc/.test(r.codecs ?? '')).at(-1);
  expect(small?.size, 'a listed H.264 quality with its size').toBeTruthy();
  const since2 = Date.now();
  const job2 = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: main.id,
    renditionId: small?.id,
  });
  const done2 = await finished(context, extensionId, job2.id, 200_000);
  await realClean(context, extensionId, serviceWorker, [job2.id], since2);
  const info = await probe(done2.path ?? '');
  console.log(
    `tiktok quality: ${done2.state} ${done2.error ?? ''} → ${done2.filename} ${done2.bytes.done} B ${JSON.stringify(info.streams)}`,
  );
  expect(done2.state, done2.error).toBe('done');
  expect(done2.bytes.done).toBe(small?.size);
  expect(info.streams.find((x) => x.type === 'video')?.width).toBe(small?.width);
});

// Plan 063 (msg 023): sites never analysed, logged out, by generic rules only. A video page must
// be ONE stream card with its qualities — no empty or second card — and download whole.
async function streamSite(
  fx: { context: BrowserContext; extensionId: string; serviceWorker: Worker },
  site: string,
  url: string,
  want: { title?: string; duration?: number },
): Promise<void> {
  const { context, extensionId, serviceWorker } = fx;
  const tag = site.toLowerCase();
  const short = (u: string) =>
    u
      .split('?')[0]
      ?.replace(/sec2?\([^)]*\)/, 'sec(…)')
      .slice(8, 130);
  const page = await context.newPage();
  const seen: string[] = [];
  page.on('pageerror', (e) => seen.push(`pageerror: ${e.message.slice(0, 200)}`));
  page.on('response', (r) => {
    const u = r.url();
    if (/\.m3u8|\.mpd|\.mp4/.test(u))
      seen.push(
        `response: ${r.status()} ${r.headers()['content-type'] ?? ''} ${r.request().resourceType()} ${short(u)}`,
      );
  });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  const tabId = await tabIdOf(serviceWorker, page);
  let list: Media[] = [];
  const describe = () =>
    list
      .map(
        (m) =>
          `${m.kind} ${m.content ?? ''} "${(m.title ?? '').slice(0, 50)}" ${m.duration ?? '?'}s ${m.renditions.map((r) => r.height).join('/')} ${m.sources.map((x) => short(x.url)).join(' + ')} [${m.sources.flatMap((x) => x.evidence.map((e) => `${e.via}@${e.frameId}`)).join('/')}]${m.earlier ? ' EARLIER' : ''}${m.offPage ? ' OFFPAGE' : ''}`,
      )
      .join(' || ');
  const log = async () => {
    for (const e of await call<{ area: string; type: string; detail?: string; at: number }[]>(
      context,
      extensionId,
      'library.diagnostics',
      { limit: 300 },
    ))
      if (e.area === 'detect')
        console.log(
          `${tag} log: ${e.at % 100000} ${e.type} ${(e.detail ?? '').replace(/sec2?\([^)]*\)/, 'sec(…)')}`,
        );
  };
  const streams = () => list.filter((m) => m.kind !== 'file' && m.renditions.length > 0);
  await expect
    .poll(
      async () => {
        list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        return streams().length;
      },
      { timeout: 45_000 },
    )
    .toBeGreaterThan(0)
    .catch(async (e) => {
      await shoot(page, `real-${tag}-nothing`);
      console.log(`${tag}: nothing; ${list.length} media: ${describe()}`);
      console.log(`${tag}: seen ${JSON.stringify(seen.slice(0, 40))}`);
      await log();
      throw e;
    });
  await page.waitForTimeout(8000);
  list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
  await shoot(page, `real-${tag}-page`);
  const badge = await serviceWorker.evaluate(
    (id) => chrome.action.getBadgeText({ tabId: id }),
    tabId,
  );
  console.log(`${tag}: badge ${badge}; ${list.length} media: ${describe()}`);
  console.log(`${tag}: seen ${JSON.stringify(seen.slice(0, 25))}`);
  await log();
  expect(streams().length, 'one stream card for the one video').toBe(1);
  expect(
    list.filter((m) => m.kind !== 'file' && m.kind !== 'mse' && !m.renditions.length),
    'no empty stream card',
  ).toEqual([]);
  expect(badge, 'the badge counts the one video').toBe('1');
  const main = streams()[0] as Media;
  const since = Date.now();
  const job = await call<Job>(context, extensionId, 'downloads.start', { tabId, mediaId: main.id });
  const done = await finished(context, extensionId, job.id, 240_000);
  await realClean(context, extensionId, serviceWorker, [job.id], since);
  console.log(
    `${tag}: ${done.state} ${done.method} ${done.error ?? ''} → ${done.filename} ${done.bytes.done} B`,
  );
  expect(done.state, done.error).toBe('done');
  // Named by the page (its title without the site's tail), not by the address.
  if (want.title) expect(done.filename).toContain(want.title.slice(0, 20));
  const info = await probe(done.path ?? '');
  console.log(`${tag}: ${JSON.stringify(info)}`);
  expect(info.streams.map((x) => x.type).sort()).toEqual(['audio', 'video']);
  const duration = want.duration ?? main.duration;
  if (duration) expect(Math.abs(info.duration - duration)).toBeLessThan(3);
}

// Dailymotion: its player asks the site what to play (a JSON answer naming the playlist) and
// signs every playlist answer afresh.
test('Dailymotion: a video page is one titled stream with its qualities, and downloads', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(300_000);
  const api = await fetch(
    'https://api.dailymotion.com/videos?limit=5&fields=id,title,duration&shorter_than=2&sort=trending',
  ).then((r) => r.json() as Promise<{ list: { id: string; title: string; duration: number }[] }>);
  const pick = api.list.find((v) => v.duration >= 20) ?? api.list[0];
  expect(pick, 'a public video from the Dailymotion API').toBeTruthy();
  console.log(`dailymotion: picked ${pick?.id} "${pick?.title}" ${pick?.duration}s`);
  await streamSite(
    { context, extensionId, serviceWorker },
    'Dailymotion',
    `https://www.dailymotion.com/video/${pick?.id}`,
    { title: pick?.title ?? '', duration: pick?.duration ?? 0 },
  );
});

// Plan 028 (owner's list): Aparat, logged out — a short video from its public "most viewed".
test('Aparat: a video page is one stream with its qualities, and downloads', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(300_000);
  const api = await fetch('https://www.aparat.com/etc/api/mostviewedvideos').then(
    (r) =>
      r.json() as Promise<{
        mostviewedvideos: { uid: string; title: string; duration: number }[];
      }>,
  );
  const list = api.mostviewedvideos.filter((v) => v.duration >= 15);
  const pick = list.sort((a, b) => a.duration - b.duration)[0];
  expect(pick, 'a public video from the Aparat API').toBeTruthy();
  console.log(`aparat: picked ${pick?.uid} "${pick?.title}" ${pick?.duration}s`);
  await streamSite(
    { context, extensionId, serviceWorker },
    'Aparat',
    `https://www.aparat.com/v/${pick?.uid}`,
    { duration: pick?.duration ?? 0 },
  );
});

// Plan 028 (owner's list): Virasty, logged out — a public hashtag page is a feed of posts, each
// video a plain <video> file on the site's CDN.
test('Virasty: videos in a public feed are listed, named by their post, and download', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(300_000);
  const page = await context.newPage();
  const seen: string[] = [];
  page.on('pageerror', (e) => seen.push(`pageerror: ${e.message.slice(0, 200)}`));
  page.on('response', (r) => {
    const type = r.headers()['content-type'] ?? '';
    if (/video|mpegurl/i.test(type) || /stream0\d/.test(r.url()))
      seen.push(`response: ${r.status()} ${type} ${r.url().split('?')[0]?.slice(8, 110)}`);
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('https://virasty.com/search', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.locator('text=posts').first().click({ timeout: 30_000 });
  await page.locator('video').first().waitFor({ timeout: 45_000 });
  const tabId = await tabIdOf(serviceWorker, page);
  let list: Media[] = [];
  await expect
    .poll(
      async () => {
        list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        return list.length;
      },
      { timeout: 45_000 },
    )
    .toBeGreaterThan(0);
  await page.waitForTimeout(4000);
  list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
  await page.evaluate(() => window.scrollTo(0, 0));
  await shoot(page, 'real-virasty-page');
  const dom = await page.evaluate(() =>
    [...document.querySelectorAll('video')].map((v) => {
      const post = v.closest('article') ?? v.parentElement?.parentElement?.parentElement;
      return {
        src: (v.currentSrc || v.src).split('?')[0]?.slice(8, 90),
        poster: v.poster.slice(8, 90),
        preload: v.preload,
        tag: post?.tagName,
        links: [...(post?.querySelectorAll('a[href]') ?? [])]
          .map((a) => (a as HTMLAnchorElement).pathname)
          .filter((h, n, all) => all.indexOf(h) === n)
          .slice(0, 6),
        text: (post as HTMLElement | undefined)?.innerText.replace(/\s+/g, ' ').slice(0, 90),
      };
    }),
  );
  console.log(`virasty dom: ${JSON.stringify(dom)}`);
  const badge = await serviceWorker.evaluate(
    (id) => chrome.action.getBadgeText({ tabId: id }),
    tabId,
  );
  console.log(
    `virasty: badge ${badge}; ${list.length} media: ${list
      .map(
        (m) =>
          `${m.kind} ${m.content ?? ''} "${(m.title ?? '').slice(0, 50)}" ${m.duration ?? '?'}s ${m.sources[0]?.size ?? '?'}B ${m.sources[0]?.container ?? '?'} ${m.sources[0]?.url.split('?')[0]?.slice(8, 80)} [${m.sources[0]?.evidence.map((e) => e.via).join('/')}]`,
      )
      .join(' || ')}`,
  );
  console.log(`virasty: seen ${JSON.stringify(seen.slice(0, 20))}`);
  const videos = list.filter((m) => m.kind === 'file' && (m.content ?? 'video') === 'video');
  expect(videos.length, 'the feed videos are listed').toBeGreaterThan(0);
  expect(list.filter((m) => m.kind === 'mse' || m.kind === 'hls').length).toBe(0);
  const main = (videos.find((v) => v.title) ?? videos[0]) as Media;
  const since = Date.now();
  const job = await call<Job>(context, extensionId, 'downloads.start', { tabId, mediaId: main.id });
  const done = await finished(context, extensionId, job.id, 200_000);
  await realClean(context, extensionId, serviceWorker, [job.id], since);
  console.log(
    `virasty: ${done.state} ${done.method} ${done.error ?? ''} → ${done.filename} ${done.bytes.done} B`,
  );
  expect(done.state, done.error).toBe('done');
  const info = await probe(done.path ?? '');
  console.log(`virasty: ${JSON.stringify(info)}`);
  expect(info.streams.some((x) => x.type === 'video')).toBe(true);
  expect(done.filename).toMatch(/\.mp4$/);
  // Named by its post, sized before playing — never the CDN's hash.
  for (const v of videos) expect(v.sources[0]?.size, 'sized by its server').toBeGreaterThan(0);
  // A post with no sentence of its own keeps the page's title; most have one.
  expect(videos.filter((v) => v.title).length, 'feed videos named by their posts').toBeGreaterThan(
    0,
  );
  expect(done.filename).not.toMatch(/^[0-9a-f]{32}\./);
  if (main.title) expect(done.filename, done.note).not.toBe('video.mp4');
});

// Plan 078: the next video after an in-app move (its item arrives in an API answer, not the
// page's first JSON), and a photo post's pictures.
test('TikTok: the next video after an in-app move is the one card; a photo post lists its pictures', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(300_000);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const ua = (await cdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome');
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US' });
  const apis: string[] = [];
  page.on('response', (r) => {
    if (/\/api\//.test(r.url())) apis.push(`${r.status()} ${r.url().split('?')[0]?.slice(8, 80)}`);
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('https://www.tiktok.com/@tiktok', {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  });
  await page.waitForTimeout(6000);
  const links = await page.$$eval('a[href*="/video/"], a[href*="/photo/"]', (as) =>
    (as as HTMLAnchorElement[]).map((a) => a.href),
  );
  const photo = links.find((h) => h.includes('/photo/'));
  console.log(`tiktok2: ${links.length} post links, first photo ${photo}`);
  const first = links.find((h) => h.includes('/video/')) ?? '';
  await page.goto(first, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  const tabId = await tabIdOf(serviceWorker, page);
  const cards = async () =>
    (await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId })).map((m) => ({
      title: (m.title ?? '').slice(0, 40),
      kind: m.kind,
      content: m.content ?? 'video',
      shown: !m.offPage && !m.earlier,
      q: m.renditions.length,
      id: /\/video\/[^/]*\/|tos[^/]*\/([^/?]+)/.exec(m.sources[0]?.url ?? '')?.[0]?.slice(0, 30),
    }));
  await expect
    .poll(async () => (await cards()).filter((c) => c.shown && c.title).length, { timeout: 45_000 })
    .toBe(1);
  const before = (await cards()).find((c) => c.shown && c.title);
  console.log(`tiktok2: first ${page.url().slice(-28)} → ${JSON.stringify(before)}`);
  // Move to the next video inside the app: the player's own "next" arrow.
  await page
    .getByRole('button', { name: 'Decline optional cookies' })
    .click({ timeout: 5000 })
    .catch(() => {});
  const moved = () =>
    page.waitForURL((u) => u.href !== first && /\/(video|photo)\//.test(u.pathname), {
      timeout: 15_000,
    });
  await page.mouse.click(859, 478);
  await moved().catch(async () => {
    console.log('tiktok2: the arrow did not move the app; clicking a "You may like" card');
    await page.mouse.click(996, 270);
    await moved().catch(() => {});
  });
  await page.waitForTimeout(8000);
  await shoot(page, 'real-tiktok-next');
  const after = await cards();
  console.log(`tiktok2: moved to ${page.url().slice(-40)}; cards ${JSON.stringify(after)}`);
  console.log(`tiktok2: api ${JSON.stringify([...new Set(apis)].slice(0, 20))}`);
  expect(page.url(), 'the app moved to another post').not.toBe(first);
  const shown = after.filter((c) => c.shown && c.content === 'video');
  expect(shown.length, 'one video card after the move').toBe(1);
  expect(shown[0]?.title).toBeTruthy();
  expect(shown[0]?.title).not.toBe(before?.title);

  // A photo post: its pictures are the cards, named by the caption.
  expect(photo, 'a photo post on the profile').toBeTruthy();
  await page.goto(photo ?? '', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  let pics: Media[] = [];
  await expect
    .poll(
      async () => {
        const list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        pics = list.filter((m) => m.content === 'image' && !m.offPage && !m.earlier && m.title);
        return pics.length;
      },
      { timeout: 45_000 },
    )
    .toBeGreaterThan(0)
    .catch(async (e) => {
      await shoot(page, 'real-tiktok-photo');
      const list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
      console.log(
        `tiktok2 photo: nothing; url ${page.url().slice(-50)}; ${JSON.stringify(list.map((m) => ({ c: m.content, t: (m.title ?? '').slice(0, 20), off: !!m.offPage, u: m.sources[0]?.url.slice(8, 60) })))}`,
      );
      throw e;
    });
  await shoot(page, 'real-tiktok-photo');
  console.log(
    `tiktok2 photo: ${pics.length} pictures: ${JSON.stringify(pics.map((m) => ({ t: (m.title ?? '').slice(0, 40), r: m.renditions.map((r) => `${r.width}x${r.height}`) })))}`,
  );
  const since = Date.now();
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: pics[0]?.id,
  });
  const done = await finished(context, extensionId, job.id, 120_000);
  await realClean(context, extensionId, serviceWorker, [job.id], since);
  console.log(
    `tiktok2 photo: ${done.state} ${done.error ?? ''} → ${done.filename} ${done.bytes.done} B`,
  );
  expect(done.state, done.error).toBe('done');
  expect(done.bytes.done).toBeGreaterThan(20_000);
});

// Plan 075: a Short (portrait, its own page shape) and a dubbed sound track of a many-dub video.
test('YouTube: a Short is one portrait video and downloads', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(240_000);
  const finder = await context.newPage();
  const cdp = await context.newCDPSession(finder);
  const ua = (await cdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome');
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US' });
  await finder.goto('https://www.youtube.com/@YouTube/shorts', {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  });
  await finder.locator('a[href^="/shorts/"]').nth(1).waitFor({ timeout: 30_000 });
  const href = await finder.$$eval('a[href^="/shorts/"]', (as) =>
    (as as HTMLAnchorElement[]).map((a) => a.href).find((h) => /\/shorts\/[\w-]{8,}/.test(h)),
  );
  await finder.close();
  console.log(`youtube short: ${href}`);
  expect(href).toBeTruthy();
  const { page, tabId, media } = await youtube(context, extensionId, serviceWorker, href ?? '');
  await shoot(page, 'real-youtube-short');
  const all = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
  console.log(
    `youtube short: "${media.title}" ${media.duration}s ${media.renditions.map((r) => `${r.width}x${r.height}:${r.codecs}`).join(' ')} | cards ${all.filter((m) => !m.offPage && !m.earlier).length}`,
  );
  expect(media.title).toBeTruthy();
  const best = media.renditions[0];
  expect((best?.height ?? 0) > (best?.width ?? 0), 'portrait').toBe(true);
  const since = Date.now();
  const job = await call<Job>(context, extensionId, 'downloads.start', {
    tabId,
    mediaId: media.id,
  });
  const done = await finished(context, extensionId, job.id, 180_000);
  await realClean(context, extensionId, serviceWorker, [job.id], since, done.method === 'record');
  console.log(
    `youtube short: ${done.method} ${done.state} ${done.error ?? ''} | ${done.note ?? ''} → ${done.filename} ${done.bytes.done} B`,
  );
  expect(done.state, done.error).toBe('done');
  expect(done.method).not.toBe('record');
  const info = await probe(done.path ?? '');
  console.log(`youtube short: ${JSON.stringify(info)}`);
  expect(info.streams.map((x) => x.type).sort()).toEqual(['audio', 'video']);
  const v = info.streams.find((x) => x.type === 'video');
  expect((v?.height ?? 0) > (v?.width ?? 0)).toBe(true);
  if (media.duration) expect(Math.abs(info.duration - media.duration)).toBeLessThan(3);

  // The next Short, reached by swiping inside the app, becomes the card.
  await page.bringToFront();
  await page.keyboard.press('ArrowDown');
  await page.waitForURL((u) => u.href !== href && /\/shorts\/[\w-]{8,}/.test(u.pathname), {
    timeout: 20_000,
  });
  let next: Media | undefined;
  await expect
    .poll(
      async () => {
        const list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
        next = list.find((m) => m.site?.name === 'youtube' && m.id !== media.id);
        return next?.renditions.length ?? 0;
      },
      { timeout: 45_000 },
    )
    .toBeGreaterThan(0)
    .catch(async (e) => {
      const list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
      await shoot(page, 'real-youtube-short-next');
      console.log(
        `youtube short next: nothing for ${page.url().slice(-22)}; ${JSON.stringify(list.map((m) => ({ k: m.kind, site: m.site?.name, t: (m.title ?? '').slice(0, 30), q: m.renditions.length })))}`,
      );
      throw e;
    });
  console.log(
    `youtube short next: ${page.url().slice(-22)} "${next?.title}" ${next?.renditions.length} qualities`,
  );
  expect(next?.title).not.toBe(media.title);
});

test('YouTube: a dubbed sound track of a many-dub video is the one saved', async ({
  context,
  extensionId,
  serviceWorker,
}) => {
  test.setTimeout(300_000);
  const { tabId, media } = await youtube(context, extensionId, serviceWorker, HIS);
  const audio = media.tracks.filter((t) => t.type === 'audio');
  const langs = [...new Set(audio.map((t) => t.lang).filter(Boolean))];
  console.log(
    `youtube dub: ${audio.length} sound tracks, ${langs.length} languages: ${langs.join(' ')}`,
  );
  expect(langs.length, 'a many-dub video').toBeGreaterThan(3);
  // A dub that is not the original: Spanish when there, else the last language listed.
  const want = langs.find((l) => /^es/.test(l ?? '')) ?? langs.at(-1);
  const pick = audio.find((t) => t.lang === want && !/stable volume|boost/i.test(t.name ?? ''));
  const original = audio[0];
  console.log(
    `youtube dub: picked ${pick?.id} "${pick?.name}" (${want}); first listed "${original?.name}"`,
  );
  expect(pick).toBeTruthy();
  const save = async (audioTrackId: string | undefined) => {
    const since = Date.now();
    const job = await call<Job>(context, extensionId, 'downloads.start', {
      tabId,
      mediaId: media.id,
      audioOnly: true,
      audioTrackId,
    });
    const done = await finished(context, extensionId, job.id, 240_000);
    const info = await probe(done.path ?? '');
    await realClean(context, extensionId, serviceWorker, [job.id], since, done.method === 'record');
    console.log(
      `youtube dub: ${audioTrackId} ${done.method} ${done.state} ${done.error ?? ''} → ${done.filename} ${done.bytes.done} B ${JSON.stringify(info)}`,
    );
    expect(done.state, done.error).toBe('done');
    expect(info.streams.map((x) => x.type)).toEqual(['audio']);
    if (media.duration) expect(Math.abs(info.duration - media.duration)).toBeLessThan(5);
    return done;
  };
  const dub = await save(pick?.id);
  const first = await save(original?.id);
  // Two different recordings of the same length: not the same bytes.
  expect(dub.bytes.done).not.toBe(first.bytes.done);
});
