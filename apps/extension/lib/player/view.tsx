// The player window (plan 125, rebuilt on the vidplayer library by plan 132): one video, its
// qualities, sound modes, picture-in-picture and fullscreen. It reads a PlaySpec and never asks
// the page anything — the tab may be gone. The player itself is the library's; this file is the
// downloader-extension adapter: spec in, remembered window size out, the sound modes as a plugin.
import type { PlaySpec } from '@downloader-extension/core';
import { playbackFor } from '@downloader-extension/core/settings';
import { useEffect, useMemo, useState } from 'react';
import type { Options, Source } from 'vidplayer';
import { VidPlayer } from 'vidplayer/react';
import { getSettings } from '../settings.ts';
import { soundPlugin } from './sound-plugin.ts';
import { saveWindowSize } from './store.ts';
import {
  autoplayPlugin,
  downloadPlugin,
  logPlugin,
  pipWindowPlugin,
  recentPlugin,
  resumePlugin,
} from './window-plugins.ts';

const OPTIONS: Options = {
  withCredentials: true, // the site's own cookies: an anime site's segments 403 without the session
  testId: 'player',
};

/** The site the video plays from: where the page was (Referer/Origin), else the file's own host. */
function siteHost(spec: PlaySpec): string | undefined {
  for (const u of [spec.headers.referer, spec.headers.origin, spec.url]) {
    try {
      if (u) return new URL(u).hostname;
    } catch {}
  }
  return undefined;
}

export function PlayerView({ spec }: { spec: PlaySpec }) {
  const source = useMemo<Source>(
    () => ({
      url: spec.url ?? '',
      kind: spec.kind,
      qualities: spec.qualities,
      start: spec.start,
      poster: spec.poster,
    }),
    [spec],
  );
  // The look-ahead and buffer rules are his, per site (plan 139): read before the player starts.
  const [prefetch, setPrefetch] = useState<Options['prefetch'] | null>(null);
  const [keep, setKeep] = useState<{ keepBuffered: boolean; bufferMaxMB: number }>({
    keepBuffered: true,
    bufferMaxMB: 200,
  });
  const [look, setLook] = useState<Options['plugins']>({});
  useEffect(() => {
    void getSettings()
      .then((s) => {
        const pb = playbackFor(s, siteHost(spec));
        setPrefetch(
          pb.prefetchUnit === 'unlimited'
            ? { unlimited: true }
            : pb.prefetchUnit === 'percent'
              ? { percent: pb.prefetch }
              : { seconds: pb.prefetch },
        );
        setLook({
          loadpercent: {
            style: pb.loaderStyle,
            windowSec: pb.chunkSeconds,
            reconnect: pb.reconnectHint === 'hint',
          },
          stats: { position: pb.statsPosition },
        });
        setKeep({ keepBuffered: pb.keepBuffered, bufferMaxMB: pb.bufferMaxMB });
      })
      .catch(() => setPrefetch({ seconds: 30 }));
  }, [spec]);
  const options = useMemo<Options>(
    () => ({
      ...OPTIONS,
      ...keep,
      plugins: look,
      prefetch: prefetch ?? undefined,
      title: spec.title,
      use: [
        autoplayPlugin,
        soundPlugin,
        pipWindowPlugin,
        resumePlugin(spec.id),
        downloadPlugin(spec),
        recentPlugin(spec),
        logPlugin(spec),
      ] as never,
    }),
    [spec, prefetch, keep, look],
  );

  // The window's size is his: kept so the next Play opens where he left it.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const onResize = () => {
      clearTimeout(t);
      t = setTimeout(() => void saveWindowSize(window.outerWidth, window.outerHeight), 400);
    };
    window.addEventListener('resize', onResize);
    return () => {
      clearTimeout(t);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  if (spec.blocked || !spec.url)
    return (
      <div className="flex h-dvh w-full flex-col bg-black text-white">
        <p className="m-0 truncate px-3 py-2 text-[13px] font-semibold" title={spec.title}>
          {spec.title}
        </p>
        <div className="grid min-h-0 flex-1 place-items-center px-6 text-center text-[13px] text-white/70">
          {spec.blocked}
        </div>
      </div>
    );
  return (
    <div className="h-dvh w-full bg-black">
      {prefetch && <VidPlayer source={source} options={options} />}
    </div>
  );
}
