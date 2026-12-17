// `pnpm fixtures generate` builds the media cache; `pnpm fixtures serve` runs the server in the
// foreground for a headless debugging session (Ctrl-C stops it). Nothing opens a browser.
import { ensureMedia } from './media.ts';
import { startFixtureServer } from './server.ts';

const cmd = process.argv[2] ?? 'generate';
if (cmd === 'generate') {
  await ensureMedia(console.log);
} else if (cmd === 'serve') {
  const s = await startFixtureServer({ log: console.log });
  const stop = () => void s.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} else {
  console.error('usage: fixtures generate|serve');
  process.exit(2);
}
