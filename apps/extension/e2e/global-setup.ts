import { startFixtureServer } from '@downloader-extension/fixtures';

/**
 * One fixture server for the whole run (127.0.0.1, free port). Workers find it through
 * DLEXT_FIXTURE_PORT; the returned teardown closes it, so nothing outlives the run (global 2-1-2).
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const server = await startFixtureServer({ log: (m) => console.log(m) });
  process.env.DLEXT_FIXTURE_PORT = String(server.port);
  return () => server.close();
}
