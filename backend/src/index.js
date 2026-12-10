import { startApp } from './app.js';

const app = await startApp(process.env);
console.log(JSON.stringify({
  level: 'info',
  msg: 'listen',
  host: app.config.host,
  port: app.config.port,
}));

function shutdown() {
  app.close();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);