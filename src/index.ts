import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { Store } from './store.ts';

const config = loadConfig();
const store = new Store(config.dataDir);
const server = serve({ fetch: createApp(config, store).fetch, port: config.port }, ({ port }) => console.log(`thumbnail-service on http://localhost:${port}`));

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close(() => { store.close(); process.exit(0); }));
