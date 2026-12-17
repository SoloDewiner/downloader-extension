// The live settings page (plan 014): loads settings, saves on Save, backup and reset.
import { diffSettings, type Settings } from '@downloader-extension/core/settings';
import { useEffect, useState } from 'react';
import { callCapability } from '../messages.ts';
import { applyTheme, POPUP_SPEED_KEY } from '../settings.ts';
import { OptionsView } from './view.tsx';

async function data<T>(name: Parameters<typeof callCapability>[0], input?: unknown): Promise<T> {
  const r = await callCapability<T>(name, input);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

export function OptionsApp() {
  const [saved, setSaved] = useState<Settings>();
  const [version, setVersion] = useState(0);
  const [note, setNote] = useState<string>();
  const [popupSpeed, setPopupSpeed] = useState<number>();
  useEffect(() => {
    void applyTheme();
    void data<Settings>('settings.get').then(setSaved, (e) => setNote(String(e)));
    void browser.storage.local.get(POPUP_SPEED_KEY).then((got) => {
      const ms = got[POPUP_SPEED_KEY];
      if (typeof ms === 'number') setPopupSpeed(ms);
    });
  }, []);
  if (!saved) return null;
  const replace = (s: Settings, msg: string) => {
    setSaved(s);
    setVersion((v) => v + 1);
    setNote(msg);
    void applyTheme();
  };
  const manifest = browser.runtime.getManifest();
  return (
    <>
      <OptionsView
        key={version}
        state={{
          appName: manifest.name,
          version: manifest.version_name ?? manifest.version,
          saved,
          ...(popupSpeed !== undefined ? { popupSpeed } : {}),
        }}
        actions={{
          save: (draft) =>
            void data<Settings>('settings.update', { ...draft, sites: draft.sites }).then(
              (s) => replace(s, 'Saved'),
              (e) => setNote(String(e)),
            ),
          reset: () => {
            if (!confirm('Put every setting back to its default?')) return;
            void data<Settings>('settings.reset').then((s) =>
              replace(s, 'All settings are back to their defaults'),
            );
          },
          exportSettings: () => {
            const blob = new Blob([JSON.stringify(diffSettings(saved), null, 2)], {
              type: 'application/json',
            });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'downloader-extension-settings.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
          },
          importSettings: (file) =>
            void file
              .text()
              .then((t) => data<Settings>('settings.update', JSON.parse(t)))
              .then(
                (s) => replace(s, `Imported ${file.name}`),
                (e) => setNote(`Couldn’t import: ${String(e)}`),
              ),
        }}
      />
      {note && (
        <div
          role="status"
          className="fixed top-3 right-3 z-30 flex items-center gap-2 rounded-md border border-success/40 bg-success-soft px-3 py-1.5 text-[12.5px] text-success-soft-foreground shadow-lg"
        >
          {note}
          <button type="button" className="font-semibold" onClick={() => setNote(undefined)}>
            OK
          </button>
        </div>
      )}
    </>
  );
}
