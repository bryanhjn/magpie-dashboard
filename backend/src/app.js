import { Collector } from './collect.js';
import { loadConfig } from './config.js';
import { MagpieClient } from './magpie.js';
import { startServer } from './server.js';
import { Store } from './store.js';

export async function startApp(env = process.env, options = {}) {
  const config = loadConfig(env);
  const store = options.store || new Store();
  const client = options.client || new MagpieClient(config.magpieUrl, options.clientOptions);
  const collector = new Collector(client, store, {
    ...options.collector,
    fxRate: config.fxRate,
    fxUrl: config.fxUrl,
  });
  const stopCollector = collector.start();
  const server = await startServer({ config, store });
  const address = server.address();
  return {
    config,
    store,
    server,
    url: `http://127.0.0.1:${address.port}`,
    close() {
      stopCollector();
      server.closeAllConnections?.();
      server.close();
    },
  };
}
