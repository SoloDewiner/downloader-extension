/// <reference types="chrome" />
// Plan 103 (msg 105): wide public-site sweep, logged out, headless on `main` only
// (DLEXT_SWEEP=1). Each site is one test that REPORTS what the popup would list and saves one
// small file (learnings/008: ≤ ~12 MB, smallest quality), probed with ffprobe. A row prints as
// `SWEEP <site> {json}` so a whole run reads as one table.

import type { Job, Media } from '@downloader-extension/core';
import type { Settings } from '@downloader-extension/core/settings';
import { filterMedia, rulesFrom } from '@downloader-extension/core/view';
import { probe } from '@downloader-extension/fixtures';
import type { Page } from '@playwright/test';
import { expect, shoot, test } from './fixtures.ts';
import { call, tabIdOf } from './helpers.ts';

test.skip(!process.env.DLEXT_SWEEP, 'set DLEXT_SWEEP=1 (runs on main only)');

const BUDGET = 12 * 1024 * 1024;

type Site = {
  name: string;
  url: string;
  /** A link on `url` to follow first (a home page → its first video page). */
  follow?: string;
  /** What the page must list at least. */
  want: 'video' | 'image';
};

const SITES: Site[] = [
  { name: 'YouTube', url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', want: 'video' },
  { name: 'YouTube Short', url: 'https://www.youtube.com/shorts/tPEE9ZwTmy0', want: 'video' },
  { name: 'Vimeo', url: 'https://vimeo.com/1084537', want: 'video' },
  { name: 'Dailymotion', url: 'https://www.dailymotion.com/video/x2z7o7s', want: 'video' },
  { name: 'archive.org', url: 'https://archive.org/details/BigBuckBunny_124', want: 'video' },
  { name: 'Instagram reel', url: 'https://www.instagram.com/reel/Dd6t2AbOPt_/', want: 'video' },
  { name: 'Instagram photo', url: 'https://www.instagram.com/nasa/', want: 'image' },
  { name: 'X post video', url: 'https://x.com/SpaceX/status/1732824684683784516', want: 'video' },
  {
    name: 'Pinterest image',
    url: 'https://www.pinterest.com/pin/10696117852183541/',
    want: 'image',
  },
  {
    name: 'TikTok',
    url: 'https://www.tiktok.com/@nasa',
    follow: 'a[href*="/video/"]',
    want: 'video',
  },
  { name: 'Aparat', url: 'https://www.aparat.com/', follow: 'a[href*="/v/"]', want: 'video' },
  {
    name: 'Filimo trailer',
    url: 'https://www.filimo.com/',
    follow: 'a[href*="/m/"]',
    want: 'video',
  },
  { name: 'Namava', url: 'https://www.namava.ir/', follow: 'a[href*="/movie/"]', want: 'video' },
  {
    name: 'Wikimedia',
    url: 'https://commons.wikimedia.org/wiki/File:Big_Buck_Bunny_4K.webm',
    want: 'video',
  },
  { name: 'Imgur', url: 'https://imgur.com/gallery/cat-yrOcXHt', want: 'image' },
  { name: 'Flickr', url: 'https://www.flickr.com/explore', want: 'image' },
  { name: 'Unsplash', url: 'https://unsplash.com/t/nature', want: 'image' },
  {
    name: 'BBC video',
    url: 'https://www.bbc.com/news/videos',
    follow: 'a[href*="/videos/c"]',
    want: 'video',
  },
  {
    name: 'TED',
    url: 'https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity',
    want: 'video',
  },
  { name: 'Streamable', url: 'https://streamable.com/moo', want: 'video' },
  {
    name: 'Twitch clip',
    url: 'https://www.twitch.tv/directory',
    follow: 'a[href*="/clip/"]',
    want: 'video',
  },
  { name: 'Coub', url: 'https://coub.com/', follow: 'a[href*="/view/"]', want: 'video' },
  { name: 'Giphy', url: 'https://giphy.com/trending-gifs', want: 'image' },
  {
    name: 'Pexels video',
    url: 'https://www.pexels.com/videos/',
    follow: 'a[href*="/video/"]',
    want: 'video',
  },
  {
    name: 'Pixabay video',
    url: 'https://pixabay.com/videos/',
    follow: 'a[href*="/videos/"][href$="/"]',
    want: 'video',
  },
  { name: 'Rumble', url: 'https://rumble.com/videos', follow: 'a[href^="/v"]', want: 'video' },
  { name: 'Bilibili', url: 'https://www.bilibili.com/video/BV1GJ411x7h7/', want: 'video' },
  {
    name: 'SoundCloud',
    url: 'https://soundcloud.com/discover',
    follow: 'a.soundTitle__title, a[href*="/"][class*="title"]',
    want: 'video',
  },
  { name: 'Namasha', url: 'https://www.namasha.com/', follow: 'a[href*="/v/"]', want: 'video' },
  {
    name: 'Varzesh3 video',
    url: 'https://video.varzesh3.com/',
    follow: 'a[href*="/video/"]',
    want: 'video',
  },
  { name: 'Wikipedia images', url: 'https://en.wikipedia.org/wiki/Cat', want: 'image' },
  { name: 'NASA images', url: 'https://www.nasa.gov/image-of-the-day/', want: 'image' },
  { name: 'HLS demo', url: 'https://hlsjs.video-dev.org/demo/', want: 'video' },
  // Plan 080: adult tubes reachable from main (most are SNI-blocked there).
  {
    name: 'Beeg',
    url: 'https://beeg.com/',
    follow: 'a[href^="/-"], a[href*="/video"]',
    want: 'video',
  },
  { name: 'HQPorner', url: 'https://hqporner.com/', follow: 'a[href*="/hdporn/"]', want: 'video' },
  { name: 'SpankBang', url: 'https://spankbang.com/', follow: 'a[href*="/video/"]', want: 'video' },
  { name: 'xHamster', url: 'https://xhamster.com/', follow: 'a[href*="/videos/"]', want: 'video' },
  { name: '4tube', url: 'https://www.4tube.com/', follow: 'a[href*="/videos/"]', want: 'video' },
];

const short = (u = '') => u.split('?')[0]?.slice(8, 100);

async function open(page: Page, url: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const ua = (await cdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome');
  await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US' });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
}

const only = process.env.DLEXT_SWEEP_ONLY?.split(',');
for (const site of SITES.filter((x) => !only || only.includes(x.name)))
  test(`sweep: ${site.name}`, async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(240_000);
    const row: Record<string, unknown> = { site: site.name };
    const report = () => console.log(`SWEEP ${site.name} ${JSON.stringify(row)}`);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 120)));
    // What the page itself fetched that looks like media, for a row that found too little.
    const net: string[] = [];
    page.on('response', (r) => {
      const type = r.headers()['content-type'] ?? '';
      const u = r.url();
      if (
        /video|mpegurl|dash|image\/(jpe?g|webp|png|gif|avif)/i.test(type) ||
        /\.(m3u8|mpd)(\?|$)/.test(u)
      )
        if (net.length < 40)
          net.push(
            `${r.status()} ${type.split(';')[0]} ${r.headers()['content-length'] ?? '?'} ${short(u)}`,
          );
    });
    try {
      await open(page, site.url);
      if (site.follow) {
        await page.waitForSelector(site.follow, { timeout: 20_000 }).catch(() => {});
        const href = await page
          .$$eval(site.follow, (as) => (as as HTMLAnchorElement[]).map((a) => a.href)[0])
          .catch(() => undefined);
        row.followed = href ?? null;
        if (!href) throw new Error(`no link ${site.follow}`);
        await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      }
      row.url = page.url();
      row.title = await page.title();
      const tabId = await tabIdOf(serviceWorker, page);
      // A player that waits for a gesture: one click on the largest video, if any.
      await page.waitForTimeout(6000);
      await page
        .locator('video')
        .first()
        .click({ timeout: 2000, trial: false })
        .catch(() => {});
      await page.mouse.wheel(0, 800).catch(() => {});
      let list: Media[] = [];
      const kinds = (want: string) =>
        list.filter((m) =>
          want === 'image'
            ? m.content === 'image'
            : m.content !== 'image' && m.content !== 'subtitle',
        );
      await expect
        .poll(
          async () => {
            list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
            return kinds(site.want).length;
          },
          { timeout: 40_000 },
        )
        .toBeGreaterThan(0)
        .catch(() => {});
      await page.waitForTimeout(4000);
      list = await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId });
      // What the popup shows: the saved filters applied (ads, tiny files…).
      const settings = await call<Settings>(context, extensionId, 'settings.get');
      const { shown, hidden } = filterMedia(
        list,
        rulesFrom(settings, new URL(page.url()).hostname),
      );
      row.hidden = hidden.length;
      if (process.env.DLEXT_SWEEP_NET) {
        row.hiddenWhy = hidden.map((h) => `${h.reason} ${short(h.media.sources[0]?.url)}`);
        const diag = await call<{ area: string; type: string; detail?: string; url?: string }[]>(
          context,
          extensionId,
          'library.diagnostics',
          { limit: 200 },
        );
        row.diag = diag
          .filter((d) => d.area === 'detect')
          .slice(-40)
          .map((d) => `${d.type} ${short(d.url)} ${(d.detail ?? '').slice(0, 120)}`);
      }
      list = shown;
      await shoot(page, `sweep-${site.name.replace(/\W+/g, '-')}`).catch(() => {});
      row.badge = await serviceWorker.evaluate(
        (id) => chrome.action.getBadgeText({ tabId: id }),
        tabId,
      );
      row.cards = list.map(
        (m) =>
          `${m.kind}/${m.content ?? '?'}${m.drm ? '/DRM' : ''} "${(m.title ?? '').slice(0, 60)}" ${m.duration ? `${Math.round(m.duration)}s ` : ''}${m.renditions.map((r) => r.height).join('/')} ${m.sources[0]?.size ? `${Math.round((m.sources[0].size ?? 0) / 1024)}K ` : ''}${short(m.sources[0]?.url)}`,
      );
      const pool = kinds(site.want).filter(
        (m) => !m.drm && (m.kind !== 'mse' || m.site?.name === 'youtube'),
      );
      if (!pool.length) {
        row.verdict = list.length
          ? `NO ${site.want.toUpperCase()} (only other kinds)`
          : 'NOTHING FOUND';
        return;
      }
      // Smallest download that still proves the route: lowest quality of the stream with the
      // most qualities, else the smallest file that fits the budget.
      const streams = pool.filter((m) => m.renditions.length);
      const pick =
        streams.sort((a, b) => b.renditions.length - a.renditions.length)[0] ??
        pool
          .filter((m) => (m.sources[0]?.size ?? 0) <= BUDGET)
          .sort((a, b) => (a.sources[0]?.size ?? 0) - (b.sources[0]?.size ?? 0))[0];
      if (!pick) {
        row.verdict = 'FOUND, every file over budget (not downloaded)';
        return;
      }
      const low = [...pick.renditions]
        .filter((r) => r.height)
        .sort((a, b) => (a.height ?? 9999) - (b.height ?? 9999))[0];
      const input: Record<string, unknown> = { tabId, mediaId: pick.id };
      if (low) input.renditionId = low.id;
      const job = await call<Job>(context, extensionId, 'downloads.start', input);
      let done: Job | undefined;
      const end = Date.now() + 150_000;
      while (Date.now() < end) {
        done = (await call<Job[]>(context, extensionId, 'downloads.list')).find(
          (j) => j.id === job.id,
        );
        if (done && /^(done|failed|canceled)$/.test(done.state)) break;
        if (done && done.bytes.done > BUDGET * 1.5) {
          await call(context, extensionId, 'downloads.cancel', { jobId: job.id });
          row.verdict = `DOWNLOAD STARTED OK, canceled at ${Math.round(done.bytes.done / 1048576)} MB (budget)`;
          return;
        }
        await page.waitForTimeout(1000);
      }
      row.job = `${done?.state} ${done?.method} ${done?.error ?? ''} → ${done?.filename} ${done?.bytes.done} B`;
      if (done?.state !== 'done') {
        row.verdict = `DOWNLOAD ${done?.state ?? 'TIMEOUT'}`;
        return;
      }
      const info = await probe(done.path ?? '').catch((e) => ({ error: String(e) }));
      row.probe = info;
      const types = 'streams' in info ? info.streams.map((s) => s.type) : [];
      row.verdict =
        site.want === 'image'
          ? types.length
            ? 'OK'
            : 'IMAGE NOT DECODABLE'
          : types.includes('video')
            ? types.includes('audio') || pick.kind === 'file'
              ? 'OK'
              : 'OK? (no audio stream)'
            : 'FILE HAS NO VIDEO';
    } catch (e) {
      row.verdict = `ERROR ${String(e).slice(0, 160)}`;
      await shoot(page, `sweep-${site.name.replace(/\W+/g, '-')}-error`).catch(() => {});
    } finally {
      row.pageErrors = errors.length;
      if (process.env.DLEXT_SWEEP_NET) row.net = net;
      report();
      await page.close().catch(() => {});
    }
  });
