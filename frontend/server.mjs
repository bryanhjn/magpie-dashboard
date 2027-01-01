// Static host for the built dashboard.
// Serves dist/, answers /config.js, and proxies /api/* to the companion service
// so the browser only ever talks to this origin and never sees the token.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
const port = Number(process.env.PORT || 3481);
const addr = process.env.HOST || '0.0.0.0';
const upstream = (process.env.WATCH_UPSTREAM || '').replace(/\/$/, '');
const watchToken = process.env.WATCH_TOKEN || '';

const types = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

// The page is served from the same origin as the proxy, so an empty baseUrl
// means "this origin" and no token reaches the browser.
function clientConfig() {
  const base = '';
  const entry = `{ sameOrigin: true, baseUrl: ${JSON.stringify(base)}, token: "" }`;
  return [
    'window.WATCH_CONFIG = {',
    '  baseUrl: "auto",',
    `  local: ${entry},`,
    `  remote: ${entry},`,
    '};',
    '',
  ].join('\n');
}

function send(res, status, type, body) {
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

function proxy(req, res) {
  const target = new URL(upstream + req.url);
  const client = target.protocol === 'https:' ? https : http;
  const headers = { ...req.headers, host: target.host };
  delete headers.cookie;
  if (watchToken) headers.authorization = 'Bearer ' + watchToken;
  let upstreamResponse = null;
  const closeUpstream = () => {
    req.off('aborted', closeUpstream);
    res.off('close', closeUpstream);
    request.destroy();
    upstreamResponse?.destroy();
  };
  const request = client.request(
    target,
    { method: req.method, headers },
    (response) => {
      upstreamResponse = response;
      if (res.destroyed) {
        closeUpstream();
        return;
      }
      res.writeHead(response.statusCode || 502, response.headers);
      response.on('error', () => {
        if (!res.destroyed) res.destroy();
      });
      response.pipe(res);
    },
  );
  req.once('aborted', closeUpstream);
  res.once('close', closeUpstream);
  res.once('finish', () => {
    req.off('aborted', closeUpstream);
    res.off('close', closeUpstream);
  });
  request.on('error', () => {
    if (res.destroyed) return;
    if (!res.headersSent) send(res, 502, 'text/plain; charset=utf-8', 'upstream unavailable');
    else res.destroy();
  });
  req.pipe(request);
}

http
  .createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://dashboard.local');
    if (upstream && url.pathname.startsWith('/api/')) {
      proxy(req, res);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, 'text/plain; charset=utf-8', 'method not allowed');
      return;
    }
    if (url.pathname === '/healthz') {
      send(res, 200, 'text/plain; charset=utf-8', 'ok');
      return;
    }
    if (url.pathname === '/config.js') {
      send(res, 200, 'text/javascript; charset=utf-8', clientConfig());
      return;
    }
    const name = decodeURIComponent(url.pathname);
    const file = path.join(root, name === '/' ? 'index.html' : name);
    if (!file.startsWith(root + path.sep) && file !== path.join(root, 'index.html')) {
      send(res, 403, 'text/plain; charset=utf-8', 'forbidden');
      return;
    }
    fs.readFile(file, (error, body) => {
      if (error) {
        send(res, 404, 'text/plain; charset=utf-8', 'not found');
        return;
      }
      send(res, 200, types[path.extname(file)] || 'application/octet-stream', body);
    });
  })
  .listen(port, addr, () => {
    console.log(`dashboard on http://${addr}:${port}`);
  });
