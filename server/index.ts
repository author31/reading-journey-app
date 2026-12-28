// Entry point: serves the built app and the API on one local port.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { setCacheDir } from './http.ts';
import { Store } from './store.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.env.RJA_DATA_DIR ?? path.join(root, 'data'));
const port = Number(process.env.PORT ?? 5175);
const host = process.env.HOST ?? '127.0.0.1';

const store = new Store(dataDir);
await store.init();
setCacheDir(store.cacheDir);

const app = createApp(store, { staticDir: path.join(root, 'dist') });
app.listen(port, host, () => {
  console.log(`Reading Journey is running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  console.log(`Sessions are stored in ${dataDir}`);
});
