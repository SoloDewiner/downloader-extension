import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';
import pkg from './package.json' with { type: 'json' };

// Build channel decides the visible name (global 4-1): every build is Dev unless
// DLEXT_CHANNEL=release is set explicitly — never a hand-edited string.
const channel = process.env.DLEXT_CHANNEL === 'release' ? 'release' : 'dev';
const dev = channel === 'dev';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
    // The pages are written against React's API and bundled with Preact (plan 036): a ~3×
    // smaller runtime for the popup's first paint. `react` stays installed for its types.
    // dedupe: workspace packages (@downloader-extension/ui) resolve Preact from this app.
    resolve: {
      alias: { react: 'preact/compat', 'react-dom': 'preact/compat' },
      dedupe: ['preact'],
    },
    define: { __DLEXT_CHANNEL__: JSON.stringify(channel) },
  }),
  manifest: {
    name: dev ? 'Downloader Extension Dev' : 'Downloader Extension',
    description: '__MSG_extDescription__',
    default_locale: 'en',
    version_name: dev ? `${pkg.version}-dev` : pkg.version,
    // 127: action.openPopup() without a gesture (the on-player button, plan 034).
    minimum_chrome_version: '127',
    permissions: [
      'tabs',
      'webRequest',
      'downloads',
      // Open a saved file from its row (plan 046).
      'downloads.open',
      'storage',
      'declarativeNetRequest',
      'scripting',
      'webNavigation',
      'offscreen',
      'unlimitedStorage',
      'tabCapture',
      'activeTab',
    ],
    host_permissions: ['<all_urls>'],
    // WebAssembly for the MP3 encoder (LAME, plan 042); everything else stays 'self'.
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    // The hidden MSE recorder frame (plan 010). use_dynamic_url: its URL changes per session,
    // so pages can't detect the extension by probing for it.
    web_accessible_resources: [
      { resources: ['recorder.html'], matches: ['<all_urls>'], use_dynamic_url: true },
    ],
    action: { default_title: dev ? 'Downloader Extension Dev' : 'Downloader Extension' },
  },
});
