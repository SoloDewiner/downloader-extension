// The player window's entry (plan 125). It gets a spec id on its address, reads the spec the
// worker left in session storage, and plays — no tab, no page, nothing to re-detect.
import '@downloader-extension/ui/styles.css';
import 'vidplayer/style.css';
import type { PlaySpec } from '@downloader-extension/core';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { logErrors } from '../../lib/diag-page.ts';
import { readSpec } from '../../lib/player/store.ts';
import { PlayerView } from '../../lib/player/view.tsx';

logErrors('player');

function App() {
  const key = new URLSearchParams(location.search).get('id') ?? '';
  const [spec, setSpec] = useState<PlaySpec | null | undefined>(undefined);
  useEffect(() => {
    void readSpec(key).then((s) => setSpec(s ?? null));
  }, [key]);
  if (spec === undefined) return null;
  if (spec === null)
    return (
      <p className="grid h-dvh place-items-center bg-black p-6 text-center text-[13px] text-white/70">
        This player has nothing to show. Press Play on the video again.
      </p>
    );
  return <PlayerView spec={spec} />;
}

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
