import { startApp } from '../src/app.js';

const token = process.env.WATCH_TOKEN || 'verify-token';
const magpieUrl = (process.env.MAGPIE_URL || 'http://127.0.0.1:3425').replace(/\/$/, '');
const failures = [];

function fail(message) {
  failures.push(message);
  console.error('FAIL', message);
}

function sensitiveStrings(value, key, out) {
  if (typeof value === 'string') {
    const named = /account|session|path|folder|prompt|error|err|host|secret|email|token|caller|access|response_id|native|ep/i.test(key || '');
    if ((named && value.length >= 8) || value.includes('sk-') || value.includes('\\') || value.includes('/config')) {
      out.add(value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) sensitiveStrings(item, key, out);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [childKey, child] of Object.entries(value)) sensitiveStrings(child, childKey, out);
  }
}

function forbiddenKeys(value, found, key = '') {
  const banned = new Set([
    'accounts', 'sessions', 'session', 'session_id', 'native_session', 'native_session_id',
    'path', 'folder', 'prompt', 'err', 'error', 'host', 'providerAccount', 'callerKeys', 'callerKey',
    'callerKeyId', 'callerKeyName', 'original_ids', 'response_id', 'client_response_id', 'request_id',
    'message_id', 'parts', 'pid', 'titleLink', 'access', 'ep', 'keys',
  ]);
  if (key && banned.has(key)) found.add(key);
  if (Array.isArray(value)) {
    for (const item of value) forbiddenKeys(item, found, key);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [childKey, child] of Object.entries(value)) forbiddenKeys(child, found, childKey);
  }
}

async function readJson(url, options) {
  const response = await fetch(url, options);
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: response.status, text, body };
}

const app = await startApp({
  ...process.env,
  WATCH_TOKEN: token,
  WATCH_ADDR: process.env.WATCH_ADDR || '127.0.0.1:0',
  MAGPIE_URL: magpieUrl,
});

try {
  const headers = { authorization: `Bearer ${token}` };
  const health = await readJson(app.url + '/healthz');
  console.log('healthz', health.status, health.body && health.body.ok === true ? 'ok' : 'bad');
  if (health.status !== 200 || health.body?.ok !== true) fail('healthz');
  const denied = await readJson(app.url + '/api/snapshot');
  console.log('snapshot_without_token', denied.status);
  if (denied.status !== 401) fail('auth');

  let snapshot = null;
  const started = Date.now();
  while (Date.now() - started < 15000) {
    const current = await readJson(app.url + '/api/snapshot', { headers });
    snapshot = current.body;
    if (
      current.status === 200 &&
      snapshot?.models?.length > 0 &&
      snapshot?.usage?.summaries?.today &&
      snapshot?.status?.usage === 'ok' &&
      snapshot?.status?.trace === 'ok' &&
      snapshot?.status?.concurrency === 'ok' &&
      snapshot?.status?.routes === 'ok' &&
      snapshot?.status?.models === 'ok' &&
      snapshot?.status?.summaries === 'ok' &&
      snapshot?.status?.quotas === 'ok' &&
      snapshot?.usage?.summaries['7d'] &&
      snapshot?.usage?.summaries['30d'] &&
      snapshot?.usage?.summaries.all
    ) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!snapshot?.usage?.summaries?.today) {
    fail('snapshot not ready: ' + JSON.stringify(snapshot?.status || {}));
  }

  const paths = ['/api/snapshot', '/api/routes', '/api/context', '/api/concurrency', '/api/models', '/api/quotas', '/api/usage', '/api/usage/requests'];
  const texts = [];
  for (const path of paths) {
    const result = await readJson(app.url + path, { headers });
    texts.push(result.text);
    console.log(path, result.status, 'bytes', Buffer.byteLength(result.text));
    if (result.status !== 200 || !result.body) fail(path + ' status ' + result.status);
  }

  const events = await fetch(app.url + '/api/events', { headers });
  const reader = events.body.getReader();
  const decoder = new TextDecoder();
  let streamed = '';
  const eventStarted = Date.now();
  while (!streamed.includes('\n\n') && Date.now() - eventStarted < 3000) {
    const chunk = await reader.read();
    if (chunk.done) break;
    streamed += decoder.decode(chunk.value, { stream: true });
  }
  await reader.cancel();
  console.log('events', events.status, streamed.startsWith('event: snapshot\n') ? 'snapshot' : 'missing');
  if (events.status !== 200 || !streamed.startsWith('event: snapshot\n')) fail('events');
  texts.push(streamed);

  const directModels = await readJson(magpieUrl + '/v1/models');
  const directToday = await readJson(magpieUrl + '/v1/magpie/usage?period=today');
  const directRoutes = await readJson(magpieUrl + '/v1/magpie/route-events/snapshot');
  const directConcurrency = await readJson(magpieUrl + '/v1/magpie/concurrency');
  const directTrace = await readJson(magpieUrl + '/v1/magpie/trace');
  const directFeed = await readJson(magpieUrl + '/v1/magpie/usage/requests?cursor=now');
  const directQuotas = await readJson(magpieUrl + '/v1/magpie/quotas');
  for (const [name, result] of [
    ['models', directModels],
    ['usage', directToday],
    ['routes', directRoutes],
    ['concurrency', directConcurrency],
    ['trace', directTrace],
    ['feed', directFeed],
    ['quotas', directQuotas],
  ]) {
    if (result.status !== 200) fail('magpie ' + name + ' ' + result.status);
  }

  const watch = JSON.parse(texts[0]);
  if (!watch.quotas) fail('missing quotas');
  if (watch.usage.summaries.today.calls !== directToday.body.calls) fail('today calls mismatch');
  if (watch.usage.summaries.today.input !== directToday.body.input) fail('today input mismatch');
  if (watch.usage.summaries.today.output !== directToday.body.output) fail('today output mismatch');
  const watchModels = new Map(watch.models.map((model) => [model.id, model.context_window]));
  let matched = 0;
  for (const model of directModels.body.data || []) {
    if (watchModels.get(model.id) === model.context_window) matched += 1;
  }
  if (matched !== (directModels.body.data || []).length) fail('model windows ' + matched);
  if (watch.concurrency.requests !== directConcurrency.body.requests) fail('concurrency mismatch');
  if (watch.concurrency.waiting !== directConcurrency.body.waiting) fail('waiting mismatch');
  if (watch.concurrency.tools !== directConcurrency.body.tools) fail('tools mismatch');
  if (watch.routes.active !== directRoutes.body.active) fail('active routes mismatch');
  const inflight = (directTrace.body.routes || []).filter((route) => route && route.done !== true).length;
  if (watch.context.length !== inflight) fail('context count mismatch');
  if (watch.usage.requests.live !== true) fail('usage feed not live');
  if (Object.hasOwn(watch.usage.requests, 'next_cursor')) fail('cursor exposed');
  if (!watch.usage.summaries['7d'] || !watch.usage.summaries['30d'] || !watch.usage.summaries.all) fail('missing periods');

  const secrets = new Set();
  for (const result of [directModels, directToday, directRoutes, directConcurrency, directTrace, directFeed]) {
    sensitiveStrings(result.body, '', secrets);
  }
  const publishedAccounts = new Set((watch.routes.items || []).map((route) => route.account).filter(Boolean));
  for (const account of publishedAccounts) {
    if (account.includes('sk-') || account.includes('://') || account.includes('..') || account.includes('\\')) {
      fail('unsafe account label');
    }
  }
  const joined = texts.join('\n');
  let leaked = 0;
  for (const secret of secrets) {
    if (publishedAccounts.has(secret)) continue;
    if (secret && joined.includes(secret)) leaked += 1;
  }
  if (leaked) fail('redaction leaks ' + leaked);
  const found = new Set();
  for (const text of texts) {
    try {
      forbiddenKeys(JSON.parse(text.replace(/^event: snapshot\ndata: /, '').trim()), found);
    } catch {
      forbiddenKeys(JSON.parse(text), found);
    }
  }
  if (found.size) fail('forbidden keys ' + [...found].join(','));

  console.log(JSON.stringify({
    today_calls: watch.usage.summaries.today.calls,
    today_input: watch.usage.summaries.today.input,
    today_output: watch.usage.summaries.today.output,
    models: watch.models.length,
    windows_matched: matched,
    active_routes: watch.routes.active,
    context: watch.context.length,
    concurrency: watch.concurrency,
    usage_rows: watch.usage.requests.rows.length,
    usage_live: watch.usage.requests.live,
    usage_gap: watch.usage.requests.gap,
    periods: Object.keys(watch.usage.summaries).sort(),
    sensitive_checked: secrets.size,
  }));
} catch (error) {
  fail(error instanceof Error ? error.name : 'verify');
} finally {
  app.close();
}

if (failures.length) {
  console.error('verify failed', failures.length);
  process.exit(1);
}
console.log('verify ok');
