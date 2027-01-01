import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

export function tokenMatches(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !provided || !expected) {
    return false;
  }
  const left = createHash('sha256').update(provided).digest();
  const right = createHash('sha256').update(expected).digest();
  return timingSafeEqual(left, right);
}

function singleHeader(value) {
  return typeof value === 'string' ? value : '';
}

export function tokenFromRequest(req) {
  const headerToken = singleHeader(req.headers['x-watch-token']);
  if (headerToken) return headerToken;
  const authorization = singleHeader(req.headers.authorization);
  const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization);
  return match ? match[1] : '';
}

function corsHeaders(origin) {
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'Authorization, X-Watch-Token, Content-Type',
    'access-control-allow-methods': 'GET, OPTIONS',
    vary: 'Origin',
  };
}

function sendJson(res, status, body, origin) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
    ...corsHeaders(origin),
  });
  res.end(payload);
}

function writeSSE(res, event, data) {
  if (res.writableEnded || res.destroyed) return false;
  return res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function handleRequest(req, res, config, store) {
  const origin = config.allowOrigin;
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(origin));
    res.end();
    return;
  }
  let url;
  try {
    url = new URL(req.url || '/', 'http://watch.local');
  } catch {
    sendJson(res, 400, { error: 'bad_request' }, origin);
    return;
  }
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'method_not_allowed' }, origin);
    return;
  }
  if (url.pathname === '/healthz') {
    sendJson(res, 200, { ok: true }, origin);
    return;
  }
  if (!tokenMatches(tokenFromRequest(req), config.token)) {
    sendJson(res, 401, { error: 'unauthorized' }, origin);
    return;
  }
  const current = store.snapshot();
  switch (url.pathname) {
    case '/api/snapshot':
      sendJson(res, 200, current, origin);
      return;
    case '/api/routes':
      sendJson(res, 200, current.routes, origin);
      return;
    case '/api/context':
      sendJson(res, 200, current.context, origin);
      return;
    case '/api/concurrency':
      sendJson(res, 200, current.concurrency, origin);
      return;
    case '/api/models':
      sendJson(res, 200, { models: current.models }, origin);
      return;
    case '/api/quotas':
      sendJson(res, 200, current.quotas, origin);
      return;
    case '/api/usage':
      sendJson(res, 200, current.usage.summaries, origin);
      return;
    case '/api/usage/requests':
      sendJson(res, 200, current.usage.requests, origin);
      return;
    case '/api/events':
      streamEvents(req, res, origin, store);
      return;
    default:
      sendJson(res, 404, { error: 'not_found' }, origin);
  }
}

function streamEvents(req, res, origin, store) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    ...corsHeaders(origin),
  });
  let closed = false;
  let unsubscribe = null;
  let heartbeat = null;
  const close = () => {
    if (closed) return;
    closed = true;
    if (heartbeat) clearInterval(heartbeat);
    unsubscribe?.();
    if (!res.destroyed) res.destroy();
  };
  req.on('close', close);
  res.on('close', close);
  res.on('error', close);
  if (!writeSSE(res, 'snapshot', store.snapshot())) {
    close();
    return;
  }
  heartbeat = setInterval(() => {
    if (!writeSSE(res, 'heartbeat', {})) close();
  }, 15000);
  heartbeat.unref?.();
  unsubscribe = store.subscribe((type, data) => {
    if (!writeSSE(res, type, data)) close();
  });
}

export function startServer({ config, store }) {
  const server = http.createServer((req, res) => {
    try {
      handleRequest(req, res, config, store);
    } catch {
      if (!res.headersSent) sendJson(res, 500, { error: 'upstream' }, config.allowOrigin);
      else res.destroy();
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => resolve(server));
  });
}
