import '@downloader-extension/ui/styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { logErrors } from '../../lib/diag-page.ts';
import { t } from '../../lib/i18n.ts';
import { PopupApp } from '../../lib/popup/app.tsx';

logErrors('popup');

// Speed budget (plan 036): when the popup's own code starts running.
performance.mark('downloader-extension:script');
// learnings/005: the HTML stays title-less so the action title keeps «Dev»; set it here.
document.title = `${browser.runtime.getManifest().name} — ${t('popupTitle')}`;
const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <StrictMode>
    <PopupApp />
  </StrictMode>,
);
