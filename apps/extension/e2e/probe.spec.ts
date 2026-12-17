/// <reference types="chrome" />
// Site probe (plan 028, learnings/007): what a real page shows and what the extension sees on
// it — a screenshot, the page's own words, console/network trouble and every detected Media.
// Not a test of anything: run by hand on `main` with DLEXT_PROBE="url [url…]"; with
// DLEXT_PROBE_CLICK="css selector" the first match is clicked and the page probed again;
// with DLEXT_PROBE_GREP="regex" the page's HTML is searched (first six hits, with context).
import type { Media } from '@downloader-extension/core';
import { shoot, test } from './fixtures.ts';
import { call, tabIdOf } from './helpers.ts';

const urls = (process.env.DLEXT_PROBE ?? '').split(/\s+/).filter(Boolean);
test.skip(!urls.length, 'set DLEXT_PROBE (runs on main only)');

for (const [i, url] of urls.entries()) {
  test(`probe ${i + 1}: ${url}`, async ({ context, extensionId, serviceWorker }) => {
    test.setTimeout(120_000);
    const page = await context.newPage();
    const seen: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') seen.push(`console: ${m.text().slice(0, 200)}`);
    });
    page.on('pageerror', (e) => seen.push(`pageerror: ${e.message.slice(0, 200)}`));
    page.on('requestfailed', (r) =>
      seen.push(`failed: ${r.url().slice(0, 140)} ${r.failure()?.errorText ?? ''}`),
    );
    const media: string[] = [];
    page.on('response', (r) => {
      const type = r.headers()['content-type'] ?? '';
      if (
        /video|audio|mpegurl|dash\+xml/i.test(type) ||
        /\.(mp4|m3u8|mpd|m4s|ts)(\?|$)/i.test(r.url())
      )
        media.push(`${r.status()} ${type.split(';')[0]} ${r.url().slice(0, 170)}`);
    });
    // JSON answers that name media files (what an API-driven site hands its player).
    const named: string[] = [];
    page.on('response', async (r) => {
      if (!/json/i.test(r.headers()['content-type'] ?? '')) return;
      const body = await r.text().catch(() => '');
      const hits = [...body.matchAll(/https?:[^"\\\s]*\.(?:m3u8|mp4|mpd)[^"\\\s]*/g)].slice(0, 3);
      if (hits.length)
        named.push(`${r.url().slice(0, 120)} → ${hits.map((h) => h[0].slice(0, 160)).join(' , ')}`);
    });
    const cdp = await context.newCDPSession(page);
    const ua = (await cdp.send('Browser.getVersion')).userAgent.replace('HeadlessChrome', 'Chrome');
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US' });
    await page.setViewportSize({ width: 1280, height: 900 });
    const look = async (tag: string) => {
      await page.waitForTimeout(9000);
      await shoot(page, `probe-${i + 1}-${tag}`).catch(() => {});
      const state = await page
        .evaluate(() => ({
          url: location.href,
          title: document.title,
          videos: [...document.querySelectorAll('video')].map((v) => ({
            src: (v.currentSrc || v.src).slice(0, 160),
            w: v.videoWidth,
            h: v.videoHeight,
            d: Math.round(v.duration || 0),
            paused: v.paused,
          })),
          og: (document.querySelector('meta[property="og:video"]') as HTMLMetaElement | null)
            ?.content,
          links: [...document.querySelectorAll('a[href]')]
            .map((a) => (a as HTMLAnchorElement).href)
            .filter((h, n, all) => all.indexOf(h) === n)
            .filter((h) => /\/(reel|reels|p|post|tv|status|v)\//.test(h) || h.includes('search'))
            .slice(0, 14),
          text: document.body?.innerText.replace(/\s+/g, ' ').slice(0, 500),
        }))
        .catch((e) => `evaluate failed: ${e}`);
      const tabId = await tabIdOf(serviceWorker, page).catch(() => undefined);
      const list = tabId
        ? await call<Media[]>(context, extensionId, 'detection.listMedia', { tabId }).catch(
            () => [],
          )
        : [];
      console.log(`PROBE ${i + 1} ${tag} page ${JSON.stringify(state)}`);
      console.log(
        `PROBE ${i + 1} ${tag} media ${JSON.stringify(list.map((m) => ({ kind: m.kind, title: m.title, site: m.site?.name, dur: m.duration, renditions: m.renditions.length, drm: m.drm, sources: m.sources.map((s) => `${s.kind} ${s.container ?? ''} ${s.size ?? ''} ${s.url.slice(0, 150)} [${s.evidence.map((e) => e.via).join('/')}]`) })))}`,
      );
      console.log(`PROBE ${i + 1} ${tag} responses ${JSON.stringify(media.slice(-12))}`);
      console.log(`PROBE ${i + 1} ${tag} named-in-json ${JSON.stringify(named.slice(-8))}`);
      console.log(`PROBE ${i + 1} ${tag} trouble ${JSON.stringify(seen.slice(-12))}`);
    };
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch((e) => {
      seen.push(`goto: ${String(e).slice(0, 200)}`);
    });
    await look('open');
    // DLEXT_PROBE_GREP="re": where the page's own HTML/JSON mentions it (what an extractor reads).
    const grep = process.env.DLEXT_PROBE_GREP;
    if (grep) {
      const hits = await page
        .evaluate((re) => {
          const html = document.documentElement.outerHTML;
          const out: string[] = [];
          for (const m of html.matchAll(new RegExp(re, 'g'))) {
            out.push(html.slice(Math.max(0, m.index - 60), m.index + 360));
            if (out.length >= 6) break;
          }
          return { size: html.length, hits: out };
        }, grep)
        .catch((e) => String(e));
      console.log(`PROBE ${i + 1} grep ${JSON.stringify(hits)}`);
    }
    const click = process.env.DLEXT_PROBE_CLICK;
    if (click && (await page.locator(click).count())) {
      await page
        .locator(click)
        .first()
        .click({ timeout: 10_000 })
        .catch((e) => {
          seen.push(`click: ${String(e).slice(0, 160)}`);
        });
      await look('clicked');
    }
  });
}
