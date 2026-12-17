// HTML for every fixture page. Each page sets <body data-state> to `ready` once its media has
// loaded (or `error: …`), so specs wait on a fact instead of a timeout.
import { FIXTURES, type Fixture, fixture, type Protection } from './catalog.ts';
import { AUDIO_CODEC, RENDITIONS } from './media.ts';

export interface PageContext {
  /** URL of a media path under this page's protections, on this page's origin. */
  m: (path: string) => string;
  /** Same path on the other fixture origin (cross-origin embeds). */
  other: (path: string) => string;
  protect: Protection[];
  query: URLSearchParams;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Media elements must opt into CORS when the server checks Origin. */
const cors = (ctx: PageContext) =>
  ctx.protect.includes('origin') ? ' crossorigin="use-credentials"' : '';

const STYLE = `
:root{color-scheme:light dark;--bg:#fafafa;--fg:#18181b;--muted:#71717a;--line:#e4e4e7}
@media (prefers-color-scheme:dark){:root{--bg:#0f0f12;--fg:#f4f4f5;--muted:#a1a1aa;--line:#27272a}}
body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,sans-serif}
header{display:flex;gap:8px;align-items:baseline;border-bottom:1px solid var(--line);padding-bottom:8px}
header b{font-size:12px;padding:1px 6px;border:1px solid var(--line);border-radius:4px}
.about,#status{color:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}
video,canvas,iframe{width:100%;aspect-ratio:16/9;background:#000;border:0}
figure{margin:0}figcaption{font-size:12px;color:var(--muted);word-break:break-all}
a{color:inherit}`;

function shell(f: Fixture | null, title: string, body: string, ctx?: PageContext): string {
  const protect = ctx?.protect.length ? ctx.protect.join(', ') : 'none';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — dlext fixture</title><link rel="icon" href="data:,"><style>${STYLE}</style>
<script src="/assets/player.js"></script></head>
<body data-state="loading"><header><a href="/">fixtures</a>${f ? `<b>${f.row}</b>` : ''}<span>${esc(title)}</span></header>
${f ? `<p class="about">${esc(f.about)} Protections: ${esc(protect)}.</p>` : ''}
<p id="status">loading</p>
${body}
</body></html>`;
}

/** Waits for every <video>/<audio> in `root` to reach loadedmetadata, then marks the page ready. */
const WATCH = `<script>
(async () => {
  const els = [...document.querySelectorAll('video[src],audio[src]')];
  const results = await Promise.all(els.map((el) => el.readyState > 0 ? null : new Promise((r) => {
    el.addEventListener('loadedmetadata', () => r(null), { once: true });
    el.addEventListener('error', () => r(el.currentSrc || el.src), { once: true });
  })));
  const failed = results.filter(Boolean);
  vg.state(failed.length ? 'error' : 'ready', failed.join(' '));
})();
</script>`;

function figure(inner: string, caption: string): string {
  return `<figure>${inner}<figcaption>${esc(caption)}</figcaption></figure>`;
}

function elementPage(f: Fixture, ctx: PageContext): string {
  // D9: `?endAt=<epoch ms>` on the page ends the live stream then (tests record to the end).
  const endAt = f.id === 'd9' ? ctx.query.get('endAt') : null;
  const items = f.media.map((item) => {
    const url = ctx.m(item.path) + (endAt ? `?endAt=${encodeURIComponent(endAt)}` : '');
    const audio =
      item.expect.kind === 'file' && item.expect.streams.every((s) => s.type === 'audio');
    if (item.via === 'link')
      return figure(`<a href="${esc(url)}" download>${esc(item.path)}</a>`, 'link only');
    const tag = audio ? 'audio' : 'video';
    return figure(
      `<${tag} src="${esc(url)}"${cors(ctx)} controls muted preload="metadata"></${tag}>`,
      item.path,
    );
  });
  return shell(f, f.title, `<div class="grid">${items.join('')}</div>${WATCH}`, ctx);
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

/** D11: the page fetches its own MPD and plays 720p + English audio through the MSE player. */
function dashPage(f: Fixture, ctx: PageContext): string {
  const item = f.media[0];
  if (!item) throw new Error('fixtures: dash page without media');
  const video = String(RENDITIONS.findIndex((r) => r.name === '720p'));
  const audio = String(RENDITIONS.length);
  return shell(
    f,
    f.title,
    `<video id="v" controls muted></video>
<script>vg.dash(document.getElementById('v'), ${json(ctx.m(item.path))}, ${json([video, audio])})
  .then(() => vg.state('ready'), (e) => vg.state('error', String(e)));</script>`,
    ctx,
  );
}

const MSE_MIME = `video/mp4; codecs="${RENDITIONS[1].codec},${AUDIO_CODEC}"`;
const D15_FRAGMENTS = 10;
/** Each D15 fragment's length (media.ts cuts 2 s fragments). */
const D15_SECONDS = 2;

/** Like animeheaven.me (plan 031): site-name title, episode <h1>, <source> mirrors, first dead. */
function mirrorsPage(f: Fixture, ctx: PageContext): string {
  const item = f.media[0];
  if (!item) throw new Error('fixtures: mirrors page without media');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Anime.Me</title>
<link rel="icon" href="data:,"><style>${STYLE}</style></head>
<body data-state="loading"><p id="status">loading</p>
<h1>A Fixture Show! Episode 7</h1>
<video id="v" controls muted preload="metadata">
<source src="${esc(ctx.m('gone/video.mp4'))}" type="video/mp4">
<source src="${esc(ctx.m(item.path))}" type="video/mp4">
</video>
<script>const v=document.getElementById('v');const ok=()=>{document.body.dataset.state='ready';document.getElementById('status').textContent='ready'};v.readyState>=1?ok():v.addEventListener('loadedmetadata',ok,{once:true});</script>
</body></html>`;
}

function d15Fetch(f: Fixture, ctx: PageContext): string {
  return shell(
    f,
    f.title,
    `<video id="v" controls muted></video>
<script>
// "Encrypted JSON" transport: base64 of the fragment XOR 0x5a.
const load = (n) => async () => {
  const { d } = await (await fetch('/api/d15/chunk?n=' + n)).json();
  const bytes = Uint8Array.from(atob(d), (c) => c.charCodeAt(0) ^ 0x5a);
  return bytes.buffer;
};
// Fetched by position like a real player (plan 073): buffer ahead, follow seeks, refill.
vg.msePlayer(document.getElementById('v'), {
  mime: ${json(MSE_MIME)}, init: load('init'), frag: (i) => load(i)(), count: ${D15_FRAGMENTS}, seconds: ${D15_SECONDS},
}).then(() => vg.state('ready'), (e) => vg.state('error', String(e)));
</script>`,
    ctx,
  );
}

/** D15 with an ABR-style switch: init, 2 fragments, init again, the remaining 8. */
function d15Switch(f: Fixture, ctx: PageContext): string {
  return shell(
    f,
    f.title,
    `<video id="v" controls muted></video>
<script>
const load = (n) => async () => {
  const { d } = await (await fetch('/api/d15/chunk?n=' + n)).json();
  return Uint8Array.from(atob(d), (c) => c.charCodeAt(0) ^ 0x5a).buffer;
};
vg.msePlayer(document.getElementById('v'), {
  mime: ${json(MSE_MIME)}, init: load('init'), frag: (i) => load(i)(), count: ${D15_FRAGMENTS}, seconds: ${D15_SECONDS}, reinitAt: 2,
}).then(() => vg.state('ready'), (e) => vg.state('error', String(e)));
</script>`,
    ctx,
  );
}

function d15Ws(f: Fixture, ctx: PageContext): string {
  return shell(
    f,
    f.title,
    `<video id="v" controls muted></video>
<script>
const ws = new WebSocket(location.origin.replace('http', 'ws') + '/ws/d15');
ws.binaryType = 'arraybuffer';
const waiting = [];
ws.onmessage = (e) => waiting.shift()(e.data);
const opened = new Promise((r) => ws.addEventListener('open', r, { once: true }));
const load = (n) => async () => { await opened; ws.send('frag:' + n); return new Promise((r) => waiting.push(r)); };
vg.msePlayer(document.getElementById('v'), {
  mime: ${json(MSE_MIME)}, init: load('init'), frag: (i) => load(i)(), count: ${D15_FRAGMENTS}, seconds: ${D15_SECONDS},
}).then(() => vg.state('ready'), (e) => vg.state('error', String(e)));
</script>`,
    ctx,
  );
}

/** Animated test card + tone; `stream()` is shared by D17 and the D18 sender. */
const CANVAS_SOURCE = `<script>
function startSource(canvas) {
  const g = canvas.getContext('2d');
  const t0 = performance.now();
  (function draw() {
    const t = (performance.now() - t0) / 1000;
    g.fillStyle = '#123'; g.fillRect(0, 0, 640, 360);
    g.fillStyle = 'hsl(' + ((t * 60) % 360) + ' 80% 55%)';
    g.fillRect(((t * 160) % 760) - 120, 120, 120, 120);
    g.fillStyle = '#fff'; g.font = '32px monospace'; g.fillText('t=' + t.toFixed(2), 24, 48);
    requestAnimationFrame(draw);
  })();
  const ac = new AudioContext();
  const osc = ac.createOscillator(); osc.frequency.value = 440;
  const dest = ac.createMediaStreamDestination();
  osc.connect(dest); osc.connect(ac.destination); osc.start();
  return { audio: dest.stream, ac };
}
</script>`;

function d17(f: Fixture, ctx: PageContext): string {
  return shell(
    f,
    f.title,
    `<canvas id="c" width="640" height="360"></canvas>${CANVAS_SOURCE}
<script>startSource(document.getElementById('c')); vg.state('ready');</script>`,
    ctx,
  );
}

function d18(f: Fixture, ctx: PageContext): string {
  return shell(
    f,
    f.title,
    `<div class="grid"><canvas id="c" width="640" height="360"></canvas><video id="v" autoplay muted playsinline></video></div>${CANVAS_SOURCE}
<script>
(async () => {
  const { audio } = startSource(document.getElementById('c'));
  const local = document.getElementById('c').captureStream(30);
  for (const t of audio.getAudioTracks()) local.addTrack(t);
  // Non-trickle ICE: hand over each SDP only once gathering is complete. Trickled candidates
  // can reach the peer before its remote description and be dropped (flaky loopback).
  const a = new RTCPeerConnection(), b = new RTCPeerConnection();
  window.__pcs = [a, b];
  const gathered = (pc) => pc.iceGatheringState === 'complete' ? Promise.resolve() : new Promise((r) =>
    pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && r()));
  const remote = new MediaStream();
  b.ontrack = (e) => { remote.addTrack(e.track); document.getElementById('v').srcObject = remote; };
  for (const t of local.getTracks()) a.addTrack(t, local);
  // Keep the resolution under CPU load (frame rate drops instead): tests assert 640 wide.
  for (const sender of a.getSenders()) {
    if (sender.track?.kind !== 'video') continue;
    const p = sender.getParameters();
    p.degradationPreference = 'maintain-resolution';
    await sender.setParameters(p).catch(() => {});
  }
  await a.setLocalDescription(await a.createOffer());
  await gathered(a);
  // IPv4 host candidates only: IPv6 self-checks can stall for tens of seconds on some hosts.
  const v4 = (d) => ({ type: d.type, sdp: d.sdp.split('\\r\\n').filter((l) => !(l.startsWith('a=candidate:') && l.split(' ')[4].includes(':'))).join('\\r\\n') });
  await b.setRemoteDescription(v4(a.localDescription));
  await b.setLocalDescription(await b.createAnswer());
  await gathered(b);
  await a.setRemoteDescription(v4(b.localDescription));
  const v = document.getElementById('v');
  await new Promise((r) => v.readyState >= 2 ? r() : v.addEventListener('loadeddata', r, { once: true }));
  vg.state('ready');
})().catch((e) => vg.state('error', String(e)));
</script>`,
    ctx,
  );
}

/** D20: one item per embedding technique, in catalog order. */
function d20(f: Fixture, ctx: PageContext): string {
  // The cross-origin frame builds its own URL; keep it out of this page's script.
  const [, open, blank, closed, lazy] = f.media.map((i) => ctx.m(i.path));
  const q = ctx.protect.length ? `?protect=${ctx.protect.join(',')}` : '';
  return shell(
    f,
    f.title,
    `<div class="grid">
${figure(`<iframe id="cross" src="${esc(ctx.other(`/p/d20/frame${q}`))}"></iframe>`, 'cross-origin iframe')}
${figure('<div id="open-host"></div>', 'open shadow root')}
${figure('<iframe id="blank"></iframe>', 'about:blank iframe, written by script')}
${figure('<div id="closed-host"></div>', 'closed shadow root')}
${figure('<div id="lazy"><button id="play" type="button">Play</button></div>', 'player created on click')}
</div>
<script>
const media = ${json({ open, blank, closed, lazy })};
// Page CSS doesn't reach into shadow roots; size each player inline.
const video = (src) => { const v = document.createElement('video'); v.src = src; v.muted = true; v.controls = true; v.style.cssText = 'width:100%;aspect-ratio:16/9;background:#000'; return v; };
const loaded = (v) => new Promise((r, j) => {
  v.addEventListener('loadedmetadata', r, { once: true });
  v.addEventListener('error', () => j(new Error('failed ' + v.src)), { once: true });
});
const inOpen = video(media.open), inClosed = video(media.closed);
document.getElementById('open-host').attachShadow({ mode: 'open' }).append(inOpen);
document.getElementById('closed-host').attachShadow({ mode: 'closed' }).append(inClosed);
const doc = document.getElementById('blank').contentDocument;
doc.open(); doc.write('<!doctype html><body style="margin:0"><video muted controls style="width:100%" src="' + media.blank + '"></video>'); doc.close();
const inBlank = doc.querySelector('video');
document.getElementById('play').addEventListener('click', () => {
  const v = video(media.lazy);
  document.getElementById('lazy').replaceChildren(v);
  loaded(v).then(() => vg.state('lazy-ready'), (e) => vg.state('error', String(e)));
});
Promise.all([inOpen, inClosed, inBlank].map(loaded))
  .then(() => vg.state('ready'), (e) => vg.state('error', String(e)));
</script>`,
    ctx,
  );
}

function d20Frame(ctx: PageContext): string {
  const item = fixture('d20').media[0];
  if (!item) throw new Error('fixtures: d20 without media');
  return shell(
    null,
    'D20 cross-origin frame',
    `<video src="${esc(ctx.m(item.path))}"${cors(ctx)} muted controls preload="metadata"></video>${WATCH}`,
  );
}

/** D21: sources only in metadata and player configs; no media element exists until play. */
function d21(f: Fixture, ctx: PageContext): string {
  const [mp4, hls, mpd, webm] = f.media.map((i) => new URL(ctx.m(i.path)).href);
  const next = { props: { pageProps: { video: { title: 'Fixture', hls, mp4 } } } };
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: 'Fixture video',
    duration: 'PT20S',
    contentUrl: hls,
    thumbnailUrl: [],
  };
  return shell(
    f,
    f.title,
    `<meta property="og:video" content="${esc(mp4 ?? '')}"><meta property="og:video:type" content="video/mp4">
<script type="application/ld+json">${json(ld)}</script>
<script id="__NEXT_DATA__" type="application/json">${json(next)}</script>
<div class="grid">
${figure('<div id="jw"></div>', 'JW-style setup() config (DASH)')}
${figure(`<div class="video-js" data-setup='${esc(JSON.stringify({ sources: [{ src: webm, type: 'video/webm' }] }))}'></div>`, 'video.js data-setup (WebM)')}
</div>
<script>
// Stand-in for the JW Player API: keeps the config on the instance, renders nothing.
window.jwplayer = (id) => ({ setup(config) { this.config = config; window.__jwConfig = config; return this; } });
jwplayer('jw').setup({ playlist: [{ title: 'Fixture', sources: [{ file: ${json(mpd)}, type: 'dash' }] }] });
vg.state('ready');
</script>`,
    ctx,
  );
}

function networkPage(f: Fixture, ctx: PageContext): string {
  const item = f.media[0];
  if (!item) throw new Error('fixtures: network page without media');
  const url = ctx.m(item.path);
  const extra =
    f.id === 'd12'
      ? `const access = await navigator.requestMediaKeySystemAccess('com.widevine.alpha', [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.64001f"', robustness: 'SW_SECURE_CRYPTO' }] }]).then(() => 'granted', (e) => e.name);
  document.getElementById('eme').textContent = 'EME com.widevine.alpha: ' + access;`
      : f.id === 'd13'
        ? `const first = /Url="([^"]+)"/.exec(text)[1].replace('{bitrate}', /Bitrate="(\\d+)"/.exec(text)[1]).replace('{start time}', /<c n="0" t="(\\d+)"/.exec(text)[1]);
  const frag = await fetch(new URL(first, url), { credentials: 'include' });
  if (!frag.ok) throw new Error(frag.status + ' ' + first);`
        : '';
  return shell(
    f,
    f.title,
    `<p id="eme"></p><pre id="manifest" style="max-height:240px;overflow:auto;font-size:11px"></pre>
<script>
(async () => {
  const url = new URL(${json(url)}, location.href);
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error(res.status + ' ' + url);
  const text = await res.text();
  document.getElementById('manifest').textContent = text.slice(0, 2000);
  ${extra}
  vg.state('ready');
})().catch((e) => vg.state('error', String(e)));
</script>`,
    ctx,
  );
}

/**
 * A site-style HLS loader: the page fetches the playlist itself and feeds TS segments to MSE.
 * D7 strips the fake PNG header before the first TS sync byte (native HLS refuses those);
 * D3-api reads a playlist served as text/plain from an extensionless API URL.
 */
function mseTsPage(f: Fixture, ctx: PageContext): string {
  const item = f.media[0];
  if (!item) throw new Error(`fixtures: ${f.id} without media`);
  const mime = `video/mp2t; codecs="${RENDITIONS[1].codec},${AUDIO_CODEC}"`;
  return shell(
    f,
    f.title,
    `<video id="v" controls muted></video>
<script>
(async () => {
  const url = new URL(${json(ctx.m(item.path))}, location.href);
  const text = await (await fetch(url, { credentials: 'include' })).text();
  const segs = text.split(/\\r?\\n/).filter((l) => l && !l.startsWith('#'));
  const strip = (u) => async () => {
    const b = new Uint8Array(await vg.fetchBytes(new URL(u, url).href)());
    let i = 0;
    while (i < b.length && !(b[i] === 0x47 && b[i + 188] === 0x47)) i++;
    return b.slice(i).buffer;
  };
  await vg.mse(document.getElementById('v'), [{ mime: ${json(mime)}, loaders: segs.map(strip) }]);
  vg.state('ready');
})().catch((e) => vg.state('error', String(e)));
</script>`,
    ctx,
  );
}

/** Plan 059: large images (a srcset pair, a <picture>, a GIF, an og:image) beside an icon. */
function imagesPage(ctx: PageContext): string {
  const m = ctx.m;
  return shell(
    null,
    'Images',
    `<meta property="og:image" content="${m('img/share.jpg')}">
<div class="grid">
${figure(`<img id="photo" alt="A test photo" src="${m('img/photo-800.jpg')}" srcset="${m('img/photo-800.jpg')} 800w, ${m('img/photo-1600.jpg')} 1600w" sizes="400px" style="width:100%">`, 'srcset 800w / 1600w')}
${figure(`<img id="gif" alt="A test animation" src="${m('img/anim.gif')}">`, 'GIF 320×240')}
${figure(`<img id="icon" alt="icon" src="${m('img/icon.png')}">`, 'icon 64×64 (not listed)')}
</div>
<script>
Promise.all([...document.images].map((i) => i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; })))
  .then(() => vg.state('ready'));
</script>`,
    ctx,
  );
}

/** Plan 060: a plain video with two <track> subtitle files beside it. */
function tracksPage(ctx: PageContext): string {
  const m = ctx.m;
  return shell(
    null,
    'Tracks',
    `<div class="grid">${figure(
      `<video controls preload="metadata" src="${m('d1/video.mp4')}">
<track kind="subtitles" srclang="en" label="English" src="${m('d4/subs-en/subs.vtt')}">
<track kind="captions" srclang="fa" label="Persian" src="${m('d4/subs-fa/subs.vtt')}">
<track kind="chapters" srclang="en" src="${m('d4/subs-en/subs.vtt?chapters')}">
</video>`,
      'video + two subtitle tracks (chapters not listed)',
    )}</div>${WATCH}`,
    ctx,
  );
}

/** Plan 063: videos the page names only in metadata, at URLs with no media extension. */
function namedPage(ctx: PageContext): string {
  const m = ctx.m;
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'VideoObject',
        name: 'Named in JSON-LD',
        contentUrl: m('d2/blob'),
        encodingFormat: 'video/mp4',
        thumbnailUrl: [m('img/share.jpg')],
      },
    ],
  };
  return shell(
    null,
    'Named videos',
    `<meta property="og:video" content="${m('d2/watch.php?id=7')}">
<meta property="og:video:type" content="video/mp4">
<script type="application/ld+json">${JSON.stringify(ld)}</script>
<p>Nothing plays here: the videos are only named in the page's metadata.</p>
<script>vg.state('ready')</script>`,
    ctx,
  );
}

/**
 * Plan 063: player families beyond JW and video.js — each keeps its source in its own kind of
 * config and nothing plays. Stand-ins for the libraries: only the config shapes are real.
 */
function playersPage(ctx: PageContext): string {
  const abs = (p: string) => new URL(ctx.m(p)).href;
  const plyr = { title: 'Plyr clip', sources: [{ src: abs('d1/video.webm'), type: 'video/webm' }] };
  return shell(
    null,
    'Player families',
    `<div class="grid">
${figure('<div id="fp"></div>', 'Flowplayer: clip.sources in the setup call (HLS)')}
${figure('<div id="clappr"></div>', 'Clappr: source in the constructor, slashes escaped (MP4)')}
${figure(`<div id="plyr" data-plyr-config='${esc(JSON.stringify(plyr))}'></div>`, 'Plyr: data-plyr-config (WebM)')}
</div>
<script>
window.flowplayer = (sel, config) => ({ sel, config });
flowplayer('#fp', { clip: { sources: [{ type: 'application/x-mpegurl', src: ${json(abs('d4/master.m3u8'))} }] } });
window.Clappr = { Player: class { constructor(o) { this.options = o; } } };
new Clappr.Player({ parentId: '#clappr', source: ${json(abs('d1/video.mp4')).replaceAll('/', '\\/')} });
vg.state('ready');
</script>`,
    ctx,
  );
}

/**
 * Plan 063 ("Scan again"): a page that shows nothing, then names its video in a way the page
 * watcher does not follow (an attribute it is not watching) when `late()` is called.
 */
function latePage(ctx: PageContext): string {
  // The address is kept in two pieces so the config scan does not find it in this script.
  const url = new URL(ctx.m('d1/video.mp4')).href;
  return shell(
    null,
    'A player that arrives late',
    `<div id="holder"></div><div id="holder2"></div>
<script>
window.late = (n) => document.getElementById(n === 2 ? 'holder2' : 'holder').setAttribute('data-video', ${json(url.slice(0, -4))} + (n === 2 ? '.we' + 'bm' : '.mp' + '4'));
vg.state('ready');
</script>`,
    ctx,
  );
}

/**
 * Plan 028 (Virasty): a feed of posts, each video a plain unplayed <video> at an address that
 * says nothing — the only name a video has is its own post's text.
 */
function feedPage(ctx: PageContext): string {
  const post = (who: string, text: string, src: string, meta: string) =>
    `<div class="post"><div><b>${who}</b> <span>@${who.toLowerCase()}</span> <span>6m</span></div>
<div><p>${text}</p></div>
<div><div><div><video preload="none" width="320" poster="${ctx.m('img/share.jpg')}" src="${ctx.m(src)}"></video><span>${meta}</span></div></div></div>
<div><span>1</span> <span>0</span> <span>28</span></div></div>`;
  return shell(
    null,
    'Feed',
    `<div id="feed">
${post('Sara', 'The crowd at the square tonight, filmed from the roof', 'd2/watch.php?id=1', '00:20 4 MB')}
<div class="post"><div><b>Omid</b></div><div><p>A post with words only, between the two videos</p></div></div>
${post('Reza', 'Why the price of oil moved this week', 'd2/stream.bin', '00:20 4 MB')}
${post('Mina', 'چرا قیمت نفت این هفته بالا می\u200cرود', 'd2/thumb.jpg', '00:20 4 MB')}
</div>
<script>vg.state('ready')</script>`,
    ctx,
  );
}

/**
 * Plan 063: the player asks the site's API what to play and never plays it (a hidden tab, a
 * click-to-play poster): the stream exists only as an address inside the JSON answer.
 */
function apiPage(ctx: PageContext): string {
  const q = new URLSearchParams({
    stream: ctx.m('d4/master.m3u8'),
    gone: ctx.m('d4/ad-schedule.m3u8'),
  });
  return shell(
    null,
    'Fixture site',
    `<p>Nothing plays here: the stream is only named in the player's API answer.</p>
<script>
fetch('/api/x/player?${q}').then((r) => r.json()).then((d) => {
  document.querySelector('p').textContent = d.title;
  vg.state('ready');
});
// An in-app move to the next video: the address changes, the player asks again.
window.next = () => {
  history.pushState({}, '', '?v=2');
  return fetch('/api/x/player?${new URLSearchParams({ stream: ctx.m('d5/index.m3u8') })}')
    .then((r) => r.json())
    .then((d) => d.title);
};
</script>`,
    ctx,
  );
}

/** The API answer of `x-api`: a stream with its title, a subtitle playlist, a dead address. */
export function apiPlayerAnswer(query: URLSearchParams): string {
  return JSON.stringify({
    id: 'x1',
    title: 'Named by the player API',
    duration: 20,
    owner: { name: 'a channel' },
    qualities: { auto: [{ type: 'application/x-mpegURL', url: query.get('stream') }] },
    advertising: { schedule: query.get('gone') },
    subtitles: { data: { en: { urls: ['https://example.invalid/subtitle/x1/en.m3u8'] } } },
  });
}

/**
 * Plans 078/079: one file the site offers in several qualities, each its own address — what a
 * site reader (X, TikTok) reports. The page reports it itself, on the hook's own channel.
 */
function qualitiesPage(ctx: PageContext): string {
  const best = ctx.m('d1/video.mp4');
  const event = {
    type: 'media',
    url: best,
    kind: 'file',
    via: 'config',
    mime: 'video/mp4',
    title: 'One file, two qualities',
    duration: 20,
    variants: [
      { url: best, width: 1280, height: 720, bandwidth: 2_000_000, codecs: 'avc1' },
      { url: ctx.m('d1/video.mov'), width: 640, height: 360, bandwidth: 500_000, codecs: 'avc1' },
    ],
  };
  return shell(
    null,
    'Qualities',
    `<p>Nothing plays here: the site names one file in two qualities.</p>
<script>
addEventListener('load', () => setTimeout(() => {
  // Encoded: the page's text must not name the files (the config scan would list each).
  postMessage({ __dlext_hook__: JSON.parse(atob('${Buffer.from(JSON.stringify(event)).toString('base64')}')) }, '*');
  vg.state('ready');
}, 300));
</script>`,
    ctx,
  );
}

/**
 * Plan 098 (commons.wikimedia.org): one <video> offering the same film in two sizes, each a
 * <source> that says its height; and a link to a web page whose address ends like a film.
 */
function sourcesPage(ctx: PageContext): string {
  return shell(
    null,
    'One film, two sizes',
    `<video controls preload="none" width="320">
<source src="${ctx.m('d1/video.mov')}" type="video/quicktime" data-width="640" data-height="360">
<source src="${ctx.m('d1/video.mp4')}" type="video/mp4" data-width="1280" data-height="720">
</video>
<p><a href="x-sources/about-the-film.webm">About this film (a page, not a file)</a></p>
<div data-video="x-sources/missing.mp4"></div>
<script>vg.state('ready')</script>`,
    ctx,
  );
}

export function fixturePage(id: string, ctx: PageContext): string | null {
  if (id === 'x-sources') return sourcesPage(ctx);
  // A site's "not found" page at an address named like a file (thumb.wikimedia.org answers so).
  if (id === 'x-sources/missing.mp4') return shell(null, 'Not found', '<p>No such file.</p>', ctx);
  if (id === 'x-sources/about-the-film.webm')
    return shell(null, 'About the film', '<p>A page whose address ends like a film.</p>', ctx);
  if (id === 'x-named') return namedPage(ctx);
  if (id === 'x-feed') return feedPage(ctx);
  if (id === 'x-late') return latePage(ctx);
  if (id === 'x-players') return playersPage(ctx);
  if (id === 'x-qualities') return qualitiesPage(ctx);
  if (id === 'x-api') return apiPage(ctx);
  if (id === 'x-tracks') return tracksPage(ctx);
  if (id === 'd20/frame') return d20Frame(ctx);
  if (id === 'x-images') return imagesPage(ctx);
  const f = FIXTURES.find((x) => x.id === id);
  if (!f) return null;
  if (f.id.startsWith('d11-')) return dashPage(f, ctx);
  switch (f.id) {
    case 'd15-fetch':
      return d15Fetch(f, ctx);
    case 'd15-ws':
      return d15Ws(f, ctx);
    case 'd1-mirrors':
      return mirrorsPage(f, ctx);
    case 'd15-switch':
      return d15Switch(f, ctx);
    case 'd17':
      return d17(f, ctx);
    case 'd18':
      return d18(f, ctx);
    case 'd20':
      return d20(f, ctx);
    case 'd21':
      return d21(f, ctx);
    case 'd7':
    case 'd3-api':
      return mseTsPage(f, ctx);
    case 'd6-skd':
    case 'd6-sample-aes':
    case 'd12':
    case 'd13':
      return networkPage(f, ctx);
    default:
      return elementPage(f, ctx);
  }
}

export function indexPage(): string {
  const rows = FIXTURES.map(
    (f) =>
      `<li><b>${f.row}</b> <a href="/p/${f.id}">${esc(f.title)}</a> — <span class="about">${esc(f.about)}</span>${f.gap ? ` <em>(gap: ${esc(f.gap)})</em>` : ''}</li>`,
  );
  return shell(
    null,
    'Fixtures',
    `<p>Add <code>?protect=referer,origin,cookie,signed,ratelimit,mobile</code> to any page. <a href="/login">Log in</a> for <code>cookie</code>.</p><ul>${rows.join('')}</ul><script>vg.state('ready')</script>`,
  );
}

export function loginPage(next: string, loggedIn: boolean): string {
  return shell(
    null,
    'Log in',
    `<p>Session: <b id="session">${loggedIn ? 'logged in' : 'logged out'}</b></p>
<form method="post" action="/login"><input type="hidden" name="next" value="${esc(next)}"><button id="login" type="submit">Log in</button></form>
<form method="post" action="/logout"><button id="logout" type="submit">Log out</button></form>
<script>vg.state('ready')</script>`,
  );
}
