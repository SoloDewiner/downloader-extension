// Fixture-page player: a minimal MSE appender and a minimal DASH client, so D11/D15 pages play
// the way real sites do (SourceBuffers, blob: src) without bundling dash.js. Served as /assets/player.js.
(() => {
  const state = (s, detail) => {
    document.body.dataset.state = s;
    const el = document.getElementById('status');
    if (el) el.textContent = detail ? `${s}: ${detail}` : s;
  };

  /** tracks: [{ mime, loaders: [() => Promise<ArrayBuffer>] }] — init first, then media. */
  async function mse(video, tracks) {
    const ms = new MediaSource();
    video.src = URL.createObjectURL(ms);
    await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
    await Promise.all(
      tracks.map(async (t) => {
        const sb = ms.addSourceBuffer(t.mime);
        for (const load of t.loaders) {
          const data = await load();
          sb.appendBuffer(data);
          await new Promise((r, j) => {
            sb.addEventListener('updateend', r, { once: true });
            sb.addEventListener('error', j, { once: true });
          });
        }
      }),
    );
    ms.endOfStream();
  }

  /**
   * A player that behaves like hls.js/Shaka for fragments it fetches itself (D15): it keeps
   * `goal` seconds buffered ahead of the playhead, fetches the fragment under a seek, refetches
   * what was evicted, and ends the stream once every fragment is in. `reinitAt`: append the init
   * segment again before that fragment (an ABR switch).
   */
  async function msePlayer(video, { mime, init, frag, count, seconds, goal = 6, reinitAt }) {
    const ms = new MediaSource();
    video.src = URL.createObjectURL(ms);
    await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
    const sb = ms.addSourceBuffer(mime);
    const append = (data) =>
      new Promise((r, j) => {
        sb.addEventListener('updateend', r, { once: true });
        sb.addEventListener('error', j, { once: true });
        sb.appendBuffer(data);
      });
    const initData = await init();
    await append(initData);
    const has = (i) => {
      const t = i * seconds + seconds / 2;
      for (let k = 0; k < sb.buffered.length; k++)
        if (sb.buffered.start(k) <= t && sb.buffered.end(k) > t) return true;
      return false;
    };
    let busy = false;
    const pump = async () => {
      if (busy || sb.updating) return;
      busy = true;
      try {
        for (;;) {
          const now = video.currentTime;
          let next = -1;
          for (let i = Math.floor(now / seconds); i < count && i * seconds < now + goal; i++)
            if (!has(i)) {
              next = i;
              break;
            }
          if (next < 0) break;
          if (reinitAt === next) await append(initData);
          await append(await frag(next));
        }
        if (
          ms.readyState === 'open' &&
          Array.from({ length: count }, (_, i) => has(i)).every(Boolean)
        )
          ms.endOfStream();
      } catch {
      } finally {
        busy = false;
      }
    };
    video.addEventListener('seeking', pump);
    video.addEventListener('timeupdate', pump);
    setInterval(pump, 250);
    await pump();
  }

  const fetchBytes = (url, range) => async () => {
    const res = await fetch(url, {
      credentials: 'include',
      headers: range ? { Range: `bytes=${range}` } : {},
    });
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return res.arrayBuffer();
  };

  const seconds = (iso) => {
    const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?/.exec(iso || '');
    return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
  };

  const child = (el, name) => [...el.children].find((c) => c.localName === name) || null;
  const children = (el, name) => [...el.children].filter((c) => c.localName === name);
  const base = (url, el) => {
    const b = child(el, 'BaseURL');
    return b ? new URL(b.textContent.trim(), url).href : url;
  };

  function fill(template, id, number, time) {
    return template
      .replaceAll('$RepresentationID$', id)
      .replace(/\$Number(?:%0(\d+)d)?\$/g, (_, w) => String(number).padStart(+w || 0, '0'))
      .replaceAll('$Time$', String(time));
  }

  /** Requests ([url, range]) for one Representation inside one Period. */
  function requests(url, rep, set, periodSeconds) {
    const id = rep.getAttribute('id');
    const tpl = child(rep, 'SegmentTemplate') || child(set, 'SegmentTemplate');
    if (tpl) {
      const out = [[new URL(fill(tpl.getAttribute('initialization'), id, 0, 0), url).href]];
      const media = tpl.getAttribute('media');
      let number = +(tpl.getAttribute('startNumber') || 1);
      const timeline = child(tpl, 'SegmentTimeline');
      if (timeline) {
        let t = 0;
        for (const s of children(timeline, 'S')) {
          if (s.hasAttribute('t')) t = +s.getAttribute('t');
          const d = +s.getAttribute('d');
          for (let i = 0; i <= +(s.getAttribute('r') || 0); i++) {
            out.push([new URL(fill(media, id, number++, t), url).href]);
            t += d;
          }
        }
      } else {
        const per = +tpl.getAttribute('duration') / +(tpl.getAttribute('timescale') || 1);
        const count = Math.ceil(periodSeconds / per - 1e-6);
        for (let i = 0; i < count; i++) out.push([new URL(fill(media, id, number++, 0), url).href]);
      }
      return out;
    }
    const list = child(rep, 'SegmentList');
    if (list) {
      const init = child(list, 'Initialization');
      const out = [
        init.hasAttribute('sourceURL')
          ? [new URL(init.getAttribute('sourceURL'), url).href]
          : [url, init.getAttribute('range')],
      ];
      for (const s of children(list, 'SegmentURL')) {
        out.push(
          s.hasAttribute('media')
            ? [new URL(s.getAttribute('media'), url).href]
            : [url, s.getAttribute('mediaRange')],
        );
      }
      return out;
    }
    const sb = child(rep, 'SegmentBase');
    const init = child(sb, 'Initialization').getAttribute('range');
    const indexEnd = +sb.getAttribute('indexRange').split('-')[1];
    return [
      [url, init],
      [url, `${indexEnd + 1}-`],
    ];
  }

  /** Plays one video and one audio Representation (by id) of every Period. */
  async function dash(video, mpdUrl, ids) {
    const res = await fetch(mpdUrl, { credentials: 'include' });
    if (!res.ok) throw new Error(`${res.status} ${mpdUrl}`);
    const doc = new DOMParser().parseFromString(await res.text(), 'application/xml');
    const mpd = doc.documentElement;
    const total = seconds(mpd.getAttribute('mediaPresentationDuration'));
    const root = base(new URL(mpdUrl, location.href).href, mpd);
    const tracks = new Map();
    for (const period of children(mpd, 'Period')) {
      const start = seconds(period.getAttribute('start'));
      const length = period.hasAttribute('duration')
        ? seconds(period.getAttribute('duration'))
        : total - start;
      const pUrl = base(root, period);
      for (const set of children(period, 'AdaptationSet')) {
        for (const rep of children(set, 'Representation')) {
          if (!ids.includes(rep.getAttribute('id'))) continue;
          const rUrl = base(base(pUrl, set), rep);
          const mime = `${rep.getAttribute('mimeType') || set.getAttribute('mimeType')}; codecs="${rep.getAttribute('codecs')}"`;
          const reqs = requests(rUrl, rep, set, length);
          const t = tracks.get(mime) || { mime, loaders: [] };
          // Later periods repeat the init segment; MSE accepts it as a re-initialisation.
          t.loaders.push(...reqs.map(([u, r]) => fetchBytes(u, r)));
          tracks.set(mime, t);
        }
      }
    }
    await mse(video, [...tracks.values()]);
  }

  window.vg = { mse, msePlayer, dash, fetchBytes, state };
})();
