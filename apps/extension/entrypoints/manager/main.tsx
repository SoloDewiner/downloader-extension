import '@downloader-extension/ui/styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { logErrors } from '../../lib/diag-page.ts';
import { t } from '../../lib/i18n.ts';
import { ManagerApp } from '../../lib/manager/app.tsx';

logErrors('downloads page');

document.title = `${browser.runtime.getManifest().name} — ${t('managerTitle')}`;
const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(
  <StrictMode>
    <ManagerApp />
  </StrictMode>,
);
