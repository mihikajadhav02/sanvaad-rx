// One way to start the app for HTTP tests, so the suite is reliable:
// - its own temporary data folder (never ./data, never shared between test files);
// - bound to 127.0.0.1 on a free port chosen by the OS (never 3000);
// - a listen error fails the test file at once instead of hanging;
// - teardown closes keep-alive sockets too, so nothing lingers between runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export async function startTestServer(name = 'sanvaad-test') {
  process.env.SANVAAD_SKIP_DOTENV = '1';
  process.env.PHARMACY_LIVE_LOOKUP = 'off'; // tests never call the pharmacy sites
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
  const { createStore } = await import('../../server/store.js');
  const { createApp } = await import('../../server/index.js');
  const { app, store } = createApp({ store: createStore({ dataDir }) });
  const server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
    s.once('error', reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = () => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => {
      fs.rmSync(dataDir, { recursive: true, force: true });
      resolve();
    });
  });
  return { base, store, dataDir, stop };
}
