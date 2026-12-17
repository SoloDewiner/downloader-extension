// downloader-extension's own player behaviours around the window (plan 140), added through the library's plugin
// API: the big window steps aside while picture-in-picture plays, and each video remembers where
// it was. Several players (different videos, different sites) never share state: each window has
// its own spec and its own entry here, keyed by the media id.
import type { PlaySpec } from '@downloader-extension/core';
import { menuRow, type Plugin } from 'vidplayer';
import { diag } from '../diag.ts';
import { callCapability } from '../messages.ts';
import { getSettings, updateSettings } from '../settings.ts';
import { readRecent, rememberRecent } from './store.ts';

/**
 * A newly opened film plays by itself (owner 2026-11-16, plan 169). The toggle sits in the player's
 * menu and the choice is remembered across windows and restarts (settings, `playback.autoplay`).
 */
export const autoplayPlugin: Plugin = {
  name: 'autoplay',
  setup(player) {
    const v = player.video;
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'vp-check';
    box.setAttribute('aria-label', 'Autoplay');
    player.tid(box, 'autoplay');
    const apply = (on: boolean) => {
      box.checked = on;
      v.autoplay = on;
      if (!on) v.pause();
    };
    box.addEventListener('change', () => {
      apply(box.checked);
      void updateSettings({ playback: { autoplay: box.checked } });
    });
    void getSettings()
      .then((s) => apply(s.playback.autoplay))
      .catch(() => {});
    return player.add('menu', menuRow('Autoplay', box), 25);
  },
};

/** While the small PiP window plays, the big window is minimised (closing it would end PiP). */
export const pipWindowPlugin: Plugin = {
  name: 'pip-window',
  setup(player) {
    let was: Browser.windows.Window['state'] | undefined;
    const onEnter = async () => {
      try {
        const w = await browser.windows.getCurrent();
        if (w.id === undefined) return;
        was = w.state;
        await browser.windows.update(w.id, { state: 'minimized' });
      } catch {}
    };
    const onLeave = async () => {
      try {
        const w = await browser.windows.getCurrent();
        if (w.id !== undefined && w.state === 'minimized')
          await browser.windows.update(w.id, {
            state: was && was !== 'minimized' ? was : 'normal',
          });
      } catch {}
    };
    player.video.addEventListener('enterpictureinpicture', onEnter);
    player.video.addEventListener('leavepictureinpicture', onLeave);
    return () => {
      player.video.removeEventListener('enterpictureinpicture', onEnter);
      player.video.removeEventListener('leavepictureinpicture', onLeave);
    };
  },
};

const KEY = 'player:positions';
const KEEP = 40;
type Positions = Record<string, { t: number; at: number }>;

async function readAll(): Promise<Positions> {
  try {
    return ((await browser.storage.local.get(KEY))[KEY] as Positions | undefined) ?? {};
  } catch {
    return {};
  }
}

/** Remembers the playing position of this media (the newest 40) and goes back to it on open. */
export const resumePlugin = (id: string): Plugin => ({
  name: 'resume',
  setup(player) {
    const v = player.video;
    let restored = false;
    const save = async () => {
      if (!Number.isFinite(v.duration) || v.currentTime < 5) return;
      const all = await readAll();
      // Near the end counts as finished: the next open starts from the beginning.
      if (v.currentTime > v.duration - 10) delete all[id];
      else all[id] = { t: v.currentTime, at: Date.now() };
      const keep = Object.entries(all)
        .sort((a, b) => b[1].at - a[1].at)
        .slice(0, KEEP);
      try {
        await browser.storage.local.set({ [KEY]: Object.fromEntries(keep) });
      } catch {}
    };
    const onMeta = async () => {
      if (restored || !Number.isFinite(v.duration)) return;
      restored = true;
      const at = (await readAll())[id]?.t;
      if (at && at > 5 && at < v.duration - 10) v.currentTime = at;
    };
    v.addEventListener('loadedmetadata', onMeta);
    v.addEventListener('pause', save);
    const iv = setInterval(() => {
      if (!v.paused) void save();
    }, 5000);
    window.addEventListener('pagehide', save);
    return () => {
      clearInterval(iv);
      v.removeEventListener('loadedmetadata', onMeta);
      v.removeEventListener('pause', save);
      window.removeEventListener('pagehide', save);
    };
  },
});

const row = (label: string, onClick: () => void, testid: string): HTMLButtonElement => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'vp-select';
  b.textContent = label;
  b.dataset.testid = testid;
  b.addEventListener('click', onClick);
  return b;
};

/** «Download» in the settings menu: queues this video through the extension's own downloader. */
export const downloadPlugin = (spec: PlaySpec): Plugin => ({
  name: 'download',
  setup(player) {
    const b = row(
      'Download',
      async () => {
        if (spec.tabId === undefined) return say('Open the page again to download.');
        b.disabled = true;
        say('Starting…');
        const r = await callCapability('downloads.start', {
          tabId: spec.tabId,
          mediaId: spec.id,
          ...(spec.start ? { renditionId: spec.start } : {}),
        });
        say(r.ok ? 'Download queued — see Downloads.' : 'Could not start: open the page again.');
        setTimeout(() => {
          b.disabled = false;
          say('');
        }, 2500);
      },
      'player-download',
    );
    const note = document.createElement('span');
    note.className = 'vp-menu-note';
    const say = (t: string) => {
      note.textContent = t;
    };
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;gap:8px;align-items:center';
    wrap.append(b, note);
    return player.add('menu', menuRow('Save', wrap), 90);
  },
});

/** Remembers this video as played lately, and lists the other recent ones in the menu. */
export const recentPlugin = (spec: PlaySpec): Plugin => ({
  name: 'recent',
  setup(player) {
    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-direction:column;gap:4px;max-width:220px';
    list.dataset.testid = 'player-recent';
    const fill = async () => {
      list.replaceChildren();
      for (const r of (await readRecent()).filter((x) => x.id !== spec.id).slice(0, 5))
        list.append(
          row(
            r.title.length > 28 ? `${r.title.slice(0, 27)}…` : r.title,
            () => void callCapability('playback.reopen', { id: r.id }),
            'player-recent-item',
          ),
        );
      if (!list.childElementCount) list.textContent = 'Nothing yet';
    };
    void fill();
    let saved = false;
    const onPlay = () => {
      if (saved) return;
      saved = true;
      void rememberRecent(spec);
    };
    player.video.addEventListener('playing', onPlay);
    const off = player.add('menu', menuRow('Recent', list), 95);
    return () => {
      player.video.removeEventListener('playing', onPlay);
      off();
    };
  },
});

/** One snapshot of what the video element knows: enough to explain a stall afterwards. */
function snapshot(v: HTMLVideoElement): Record<string, unknown> {
  const ranges: string[] = [];
  for (let i = 0; i < v.buffered.length; i++)
    ranges.push(`${v.buffered.start(i).toFixed(1)}-${v.buffered.end(i).toFixed(1)}`);
  return {
    t: Math.round(v.currentTime * 10) / 10,
    dur: Number.isFinite(v.duration) ? Math.round(v.duration) : null,
    ready: v.readyState,
    net: v.networkState,
    paused: v.paused,
    seeking: v.seeking,
    rate: v.playbackRate,
    ranges,
    err: v.error ? `${v.error.code}:${v.error.message}` : undefined,
    src: v.currentSrc.replace(/\?.*$/, ''),
    // Which loading path is in use (docs/loading-model.md): a plain film the player owns reports
    // its own windows; without them the browser is loading it.
    owned: v.dataset.plainPieces ? Number(v.dataset.plainPieces) : undefined,
    windows: v.dataset.plainAppends ? Number(v.dataset.plainAppends) : undefined,
    plainErr: v.dataset.plainError,
    plainWhy: v.dataset.plainWhy,
    // The picture itself (owner 2026-11-20): a freeze while the sound plays leaves `t` moving and
    // these two standing still, which is the only way to see it from the log afterwards.
    frames: v.getVideoPlaybackQuality().totalVideoFrames,
    dropped: v.getVideoPlaybackQuality().droppedVideoFrames,
    // Frames that reached the SCREEN (owner 2026-11-20, plan 179). `frames` above counts what the
    // decoder produced, so a picture held over a working decoder looks healthy there; this one
    // stands still through a freeze while `t` keeps moving.
    presented: v.dataset.presented ? Number(v.dataset.presented) : undefined,
    held: v.dataset.held ? Number(v.dataset.held) : undefined,
    // How long a window's opening reads took, and how long until its first fragment reached the
    // buffer (owner 2026-12-02, plan 183). The bar is empty for exactly that long after a seek or
    // an open, so the pair names a dead stretch the ranges alone cannot.
    look: v.dataset.plainLook ? Number(v.dataset.plainLook) : undefined,
    first: v.dataset.plainFirst ? Number(v.dataset.plainFirst) : undefined,
    // Which window the loader asked for (`asked:start:end`), and how many partial GOPs it had to
    // take back to keep the film whole (owner 2026-12-03, plan 184): a hole on the bar names its
    // window here, and `trims` says whether a stopped window had left the film short.
    win: v.dataset.plainWindow,
    trims: v.dataset.plainTrims ? Number(v.dataset.plainTrims) : undefined,
    // A hidden page shows no frames by design: without this, a held picture in the log is
    // ambiguous (plan 179/184).
    vis: document.visibilityState,
  };
}

/**
 * The player in the diagnostics log (owner 2026-11-12): every wait, jump, error and stop with the
 * loaded ranges, a heartbeat every 5 s while it plays or waits (trace level), always on. Read it
 * with `library.diagnostics`; rows have area `player` and the media id.
 */
export function logPlugin(spec: PlaySpec): Plugin {
  return {
    name: 'player-log',
    setup(player) {
      const v = player.video;
      const row = (
        level: 'info' | 'trace' | 'warn' | 'error',
        what: string,
        extra?: Record<string, unknown>,
      ) =>
        diag({
          area: 'player',
          level,
          type: level === 'error' ? 'failed' : 'step',
          mediaId: spec.id,
          detail: what,
          data: { ...snapshot(v), ...extra },
        });
      row('info', 'player opened', { kind: spec.kind, qualities: spec.qualities.length });
      let waitStart = 0;
      const on = (ev: string, f: () => void) => {
        v.addEventListener(ev, f);
        return () => v.removeEventListener(ev, f);
      };
      const offs = [
        on('waiting', () => {
          waitStart ||= Date.now();
          row('warn', 'waiting for data');
        }),
        on('playing', () => {
          if (waitStart) row('info', `playing again after ${Date.now() - waitStart} ms`);
          waitStart = 0;
        }),
        on('seeking', () => row('info', 'seeking')),
        on('seeked', () => row('info', 'seeked')),
        on('stalled', () => row('warn', 'browser says stalled')),
        on('error', () => row('error', 'media error')),
        on('ended', () => row('info', 'ended')),
        on('pause', () => row('trace', 'paused')),
        on('play', () => row('trace', 'play')),
        on('ratechange', () => row('trace', 'rate')),
        on('loadedmetadata', () => row('info', 'metadata loaded')),
        on('emptied', () => row('warn', 'source emptied')),
        on('abort', () => row('warn', 'load aborted')),
        player.on('recovering', (n: number) => row('warn', `recovering try ${n}`)),
        // Owner 2026-11-20 (plan 179): the sound ran on while no new picture reached the screen.
        player.on('held', (t: number) => row('warn', 'picture held, playhead nudged', { at: t })),
        // Owner 2026-11-17 (plans 172/173): the film was about to reach a hole between two loaded
        // parts and the browser was asked for it — the blue bar must never hide one of these.
        player.on('holefill', (t: number) => row('info', 'asked for the hole ahead', { at: t })),
        player.on('loading', (l: boolean) => row('trace', l ? 'loading' : 'loaded')),
        player.on('error', (m: string | undefined) => m && row('error', `player error: ${m}`)),
      ];
      const beat = setInterval(() => {
        if (!v.paused || v.seeking || v.readyState < 3) row('trace', 'heartbeat');
      }, 5000);
      const bye = () => row('info', 'window closing');
      window.addEventListener('pagehide', bye);
      return () => {
        clearInterval(beat);
        window.removeEventListener('pagehide', bye);
        for (const f of offs) f();
      };
    },
  };
}
