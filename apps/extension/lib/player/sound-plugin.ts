// downloader-extension's own player feature, added to the library through its plugin API (plan 132): the
// three sound modes. Picture only mutes; sound only covers the picture and keeps the sound.
import { menuRow, type Plugin } from 'vidplayer';

export type SoundMode = 'both' | 'picture' | 'sound';

const LABEL: Record<SoundMode, string> = {
  both: 'Picture and sound',
  picture: 'Picture only',
  sound: 'Sound only',
};

export const soundPlugin: Plugin = {
  name: 'sound',
  setup(player) {
    let mode: SoundMode = 'both';
    const select = document.createElement('select');
    select.className = 'vp-select';
    select.setAttribute('aria-label', 'Sound');
    player.tid(select, 'sound');
    for (const m of Object.keys(LABEL) as SoundMode[]) select.append(new Option(LABEL[m], m));

    // Sound only: the picture is covered, the control bar stays reachable so it can still pause.
    const cover = document.createElement('div');
    cover.style.cssText =
      'position:absolute;inset:0;display:grid;place-items:center;background:#000;pointer-events:none';
    cover.hidden = true;
    cover.textContent = 'Sound only';
    cover.style.color = 'rgb(255 255 255 / 0.5)';
    if (player.source.poster) {
      cover.textContent = '';
      const img = document.createElement('img');
      img.src = player.source.poster;
      img.alt = '';
      img.style.cssText = 'max-width:100%;max-height:100%;opacity:.5';
      cover.append(img);
    }

    const apply = (m: SoundMode) => {
      mode = m;
      select.value = m;
      player.video.muted = m === 'picture';
      cover.hidden = m !== 'sound';
    };
    select.addEventListener('change', () => apply(select.value as SoundMode));
    player.keymap.set('m', () => apply(mode === 'both' ? 'picture' : 'both'));
    const off = [player.add('menu', menuRow('Sound', select), 30), player.add('overlay', cover, 5)];
    return () => {
      player.keymap.delete('m');
      for (const f of off) f();
    };
  },
};
