import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { startApp } from '../src/app.js';
import { Collector, sleep } from '../src/collect.js';
import { MagpieClient, MagpieError } from '../src/magpie.js';
import { publicContext, publicModel, publicQuotas, publicRouteAccount, publicSummary, publicUsageRow, routeId36 } from '../src/redact.js';
import { Store } from '../src/store.js';

const SECRET = {
  prompt: 'PROMPT_TEXT_SHOULD_NOT_LEAK',
  path: '/config/magpie/secret-folder',
  email: 'person@example.com',
  key: 'sk-live-secret-value',
  session: 'session-abc-should-not-leak',
  error: 'ERROR_TEXT_SHOULD_NOT_LEAK',
  account: 'account-name-should-not-leak',
  host: 'secret.host.example',
  cursor: 'cursor-SHOULD-NOT-LEAK',
  routeCursor: 'epoch-SHOULD-NOT-LEAK',
};

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}`,
        close() {
          server.closeAllConnections?.();
          server.close();
        },
      });
    });
  });
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        if (predicate()) {
          resolve();
          return;
        }
      } catch (error) {
        reject(error);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error('timed out'));
        return;
      }
      setTimeout(tick, 20);
    };
    tick();
  });
}

test('route ids use the same base36 as magpie route events', () => {
  assert.equal(routeId36(36), '10');
  assert.equal(routeId36(35), 'z');
  assert.equal(routeId36(1796898760388), BigInt(1796898760388).toString(36));
});

test('quotas keep only Grok, Trae CN, OpenCode Go and Copilot figures', () => {
  const now = Date.parse('2026-12-13T02:00:00Z');
  const resetsAt = '2026-12-18T08:00:00Z';
  const quotas = publicQuotas({
    data: [
      {
        provider: 'grok',
        user: SECRET.email,
        error: SECRET.error,
        readAt: '2026-12-11T07:59:00Z',
        windows: [{ name: '7 days', used: 33, remaining: 67, resetsAt }],
      },
      {
        provider: 'trae-cn',
        user: 'first',
        readAt: '2026-12-11T07:59:30Z',
        windows: [{ name: 'Credits', used: 50, amount: 100, limit: 200, unit: 'credits', resetsAt }],
      },
      {
        provider: 'trae-cn',
        user: 'second',
        windows: [{ name: 'Credits', amount: 30, limit: 60, unit: 'credits', resetsAt }],
      },
      {
        provider: 'copilot',
        user: SECRET.account,
        windows: [{ name: 'Premium requests', used: 14.055, remaining: 85.945, display: '843.3 / 6000', resetsAt }],
      },
      {
        provider: 'codex',
        user: SECRET.email,
        windows: [{ name: '30 days', used: 5, remaining: 95, resetsAt }],
      },
      {
        provider: 'opencode-go',
        name: 'OpenCode Go',
        user: SECRET.email,
        error: SECRET.error,
        pin: 'opencode-go/secret-pin',
        windows: [
          { name: '5 hours', used: 0, remaining: 100, spendWhy: 'short' },
          { name: '7 days', used: 9, remaining: 91, resetsAt: '2026-12-19T02:00:00Z', spendWhy: 'still' },
          { name: 'Month', used: 51, remaining: 49, resetsAt: '2026-12-16T02:00:00Z', spendWhy: 'still' },
        ],
      },
    ],
  }, now);
  assert.equal(quotas.grok.remaining, 67);
  assert.equal(quotas.grok.pace, -8);
  assert.equal(quotas.grok.paceAt, 75);
  assert.equal(quotas.trae.total.available, 130);
  assert.equal(quotas.trae.total.used, 130);
  assert.equal(quotas.trae.total.limit, 260);
  assert.deepEqual(quotas.trae.rows.map((item) => item.name), ['first', 'second']);
  assert.equal(quotas.copilot.available, 5156.7);
  assert.equal(quotas.copilot.used, 843.3);
  assert.equal(quotas.copilot.limit, 6000);
  assert.deepEqual(quotas.opencodeGo.rows.map((item) => item.key), ['5h', '7d', 'month']);
  assert.equal(quotas.opencodeGo.rows[0].used, 0);
  assert.equal(quotas.opencodeGo.rows[0].remaining, 100);
  assert.equal(quotas.opencodeGo.rows[0].pace, undefined);
  assert.equal(quotas.opencodeGo.rows[1].used, 9);
  assert.equal(quotas.opencodeGo.rows[1].remaining, 91);
  assert.equal(quotas.opencodeGo.rows[1].pace, 5.3);
  assert.equal(quotas.opencodeGo.rows[1].paceAt, 85.7);
  assert.equal(quotas.opencodeGo.rows[2].used, 51);
  assert.equal(quotas.opencodeGo.rows[2].remaining, 49);
  assert.equal(quotas.opencodeGo.rows[2].pace, 39);
  assert.equal(quotas.opencodeGo.rows[2].paceAt, 10);
  const encoded = JSON.stringify(quotas);
  for (const secret of Object.values(SECRET)) assert.equal(encoded.includes(secret), false, 'secret leaked');
  assert.equal(encoded.includes('spendWhy'), false);
  assert.equal(encoded.includes('secret-pin'), false);
});

test('redaction keeps tokens and drops prompt, account, path, and error text', () => {
  const summary = publicSummary({
    period: 'today',
    since: '2026-12-10T00:00:00+08:00',
    calls: 53,
    input: 10,
    path: SECRET.path,
    accounts: [{ account: SECRET.account }],
    sessions: [{ id: SECRET.session }],
    callerKeys: [{ callerKeyName: SECRET.key }],
    agents: [{ id: 'demo-agent', calls: 53, name: SECRET.account }],
    models: [{ provider: 'demo', model: 'demo-model', host: SECRET.host, id: SECRET.host }],
  });
  const row = publicUsageRow({
    id: 'rowabc123',
    seq: 7,
    origin: 'gateway',
    t: '2026-12-10T01:02:03Z',
    agent: 'demo-agent',
    provider: 'demo',
    model: 'demo-model',
    req: 'demo-model',
    served: 'demo-served',
    in: 11,
    out: 4,
    status: 500,
    route_id: 36,
    err: SECRET.error,
    session: SECRET.session,
    host: SECRET.host,
    providerAccount: SECRET.account,
    original_ids: { session_id: SECRET.session },
  });
  const canceled = publicUsageRow({ id: 'rowcanceled1', status: 499, t: '2026-12-10T01:02:03Z' });
  const context = publicContext(
    {
      id: 36,
      done: false,
      model: 'demo-model',
      folder: SECRET.path,
      error: SECRET.error,
      prompt: { tokens: 300000, window: 100000, parts: [{ text: SECRET.prompt }] },
    },
    new Map([['demo-model', 272000]]),
  );
  const fallback = publicContext(
    { id: 36, done: false, model: 'demo-model', prompt: { tokens: 1000, window: 0 } },
    new Map([['demo-model', 272000]]),
  );
  const finished = publicContext(
    { id: 35, done: true, prompt: { tokens: 1, window: 2, parts: [{ text: SECRET.prompt }] } },
    new Map(),
  );
  const encoded = JSON.stringify({ summary, row, canceled, context, fallback, finished });
  for (const secret of Object.values(SECRET)) assert.equal(encoded.includes(secret), false, 'secret leaked');
  assert.equal(summary.calls, 53);
  assert.equal(summary.agents[0].id, 'demo-agent');
  assert.equal(summary.models[0].model, 'demo-model');
  assert.equal(Object.hasOwn(summary, 'path'), false);
  assert.equal(Object.hasOwn(summary, 'accounts'), false);
  assert.equal(row.input, 11);
  assert.equal(row.failed, true);
  assert.equal(row.route_id, '10');
  assert.equal(canceled.failed, false);
  assert.equal(context.ratio, 3);
  assert.deepEqual(context.parts, []);
  assert.equal(fallback.window, 272000);
  assert.equal(fallback.ratio, 1000 / 272000);
  assert.equal(finished, null);
  assert.equal(publicModel({ id: 'demo/model@fast', context_window: 5 }).id, 'demo/model@fast');
});


test('the current trace try supplies only its account label', () => {
  const named = publicRouteAccount({
    id: 36,
    done: false,
    prompt: { parts: [{ text: SECRET.prompt }] },
    folder: SECRET.path,
    error: SECRET.error,
    tries: [
      { id: 'old-seat', model: 'demo-model' },
      { id: 'seat-1', model: 'demo-model', error: SECRET.error },
    ],
    order: [
      { id: 'old-seat', model: 'demo-model', who: 'first-account' },
      {
        id: 'seat-1',
        model: 'demo-model',
        who: 'ada@example.com',
        user: SECRET.email,
        kind: 'account',
      },
      { id: 'secret-seat', model: 'demo-model', who: 'sk-live-secret-value' },
    ],
  });
  assert.deepEqual(named, { id: '10', account: 'ada@example.com' });
  const hiddenKey = publicRouteAccount({
    id: 36,
    done: false,
    tries: [{ id: 'secret-seat', model: 'demo-model' }],
    order: [{ id: 'secret-seat', model: 'demo-model', who: 'sk-live-secret-value', user: SECRET.email }],
  });
  assert.equal(hiddenKey.account, SECRET.email);
  assert.equal(JSON.stringify(hiddenKey).includes('sk-live'), false);
  assert.equal(publicRouteAccount({
    id: 36,
    done: false,
    tries: [{ id: 'secret-seat', model: 'demo-model' }],
    order: [{ id: 'secret-seat', model: 'demo-model', who: 'sk-live-secret-value' }],
  }), null);
  assert.equal(publicRouteAccount({ id: 36, done: false, tries: [], order: [{ id: 'seat-1', who: 'ada@example.com' }] }), null);
  assert.equal(JSON.stringify(named).includes(SECRET.prompt), false);
  assert.equal(JSON.stringify(named).includes(SECRET.email), false);
});

test('trace account stays on the route across later route events', () => {
  const store = new Store();
  store.replaceRoutes({
    cursor: 'epoch:1',
    routes: [{ id: '10', phase: 'attempt', agent: 'demo-agent', provider: 'demo', model: 'demo-model', attempt: 1, fallback: false }],
  });
  store.setTrace({
    routes: [{
      id: 36,
      done: false,
      model: 'demo-model',
      prompt: { tokens: 12, window: 100 },
      tries: [{ id: 'seat-1', model: 'demo-model' }],
      order: [{ id: 'seat-1', model: 'demo-model', who: 'ada@example.com', user: SECRET.email }],
    }],
  });
  assert.equal(store.routesView().items[0].account, 'ada@example.com');
  store.applyRouteEvent({
    cursor: 'epoch:2',
    route: { id: '10', phase: 'responding', agent: 'demo-agent', provider: 'demo', model: 'demo-model', attempt: 1, fallback: false, ttft_ms: 40 },
  });
  assert.equal(store.routesView().items[0].account, 'ada@example.com');
  assert.equal(store.routesView().items[0].phase, 'responding');
  assert.equal(JSON.stringify(store.snapshot()).includes(SECRET.email), false);
});

test('the finished route keeps the context it had when it ended', () => {
  const store = new Store();
  store.replaceRoutes({
    cursor: 'epoch:1',
    routes: [{ id: '10', phase: 'responding', agent: 'demo-agent', provider: 'demo', model: 'demo-model', attempt: 1, fallback: false }],
  });
  store.setTrace({
    routes: [{
      id: 36,
      done: false,
      model: 'demo-model',
      prompt: { tokens: 368201, window: 1000000 },
    }],
  });
  assert.equal(store.context[0].tokens, 368201);
  store.applyRouteEvent({
    cursor: 'epoch:2',
    route: { id: '10', phase: 'done', agent: 'demo-agent', provider: 'demo', model: 'demo-model', attempt: 1, fallback: false, status: 200, ms: 1200 },
  });
  assert.equal(store.routesView().active, 0);
  const recent = store.routesView().recent[0];
  assert.equal(recent.id, '10');
  assert.equal(recent.phase, 'done');
  assert.equal(recent.context.tokens, 368201);
  assert.equal(recent.context.window, 1000000);
  store.setTrace({ routes: [] });
  assert.equal(store.context.length, 0);
  assert.equal(store.routesView().recent[0].context.tokens, 368201);
  assert.equal(JSON.stringify(store.snapshot()).includes('10'), true);
});

test('done and dropped routes leave the active set after the final event', () => {
  const store = new Store();
  const seen = [];
  store.subscribe((type, data) => seen.push({ type, data }));
  store.replaceRoutes({
    cursor: SECRET.routeCursor,
    routes: [{ id: 'abc', phase: 'started', agent: 'demo-agent', attempt: 1, fallback: false }],
  });
  store.applyRouteEvent({
    cursor: 'epoch:2',
    kind: 'request_finished',
    route: { id: 'abc', phase: 'done', agent: 'demo-agent', attempt: 1, fallback: false, status: 200, ms: 10 },
  });
  store.applyRouteEvent({
    cursor: 'epoch:3',
    kind: 'request_dropped',
    route: { id: 'gone', phase: 'dropped', agent: 'demo-agent', attempt: 1, fallback: true },
  });
  assert.equal(store.routesView().active, 0);
  assert.equal(JSON.stringify(store.snapshot()).includes(SECRET.routeCursor), false);
  assert.equal(seen.some((event) => event.type === 'route' && event.data.removed && event.data.route.id === 'abc'), true);
  assert.equal(seen.some((event) => event.type === 'route' && event.data.route.phase === 'dropped'), true);
});

test('an expired usage cursor resets to now instead of reading the ledger', async () => {
  const store = new Store();
  store.usageCursor = 'old-cursor';
  const seen = [];
  const client = {
    async usageRequests(cursor) {
      seen.push(cursor);
      if (seen.length === 1) throw new MagpieError('cursor_expired', 410);
      return { rows: [], deleted: [], next_cursor: SECRET.cursor, has_more: false };
    },
  };
  const collector = new Collector(client, store);
  await collector.pollUsage();
  assert.equal(store.snapshot().usage.requests.gap, true);
  await collector.pollUsage();
  assert.deepEqual(seen, ['old-cursor', 'now']);
  assert.equal(seen.includes('start'), false);
  assert.equal(store.snapshot().usage.requests.gap, false);
  assert.equal(store.snapshot().usage.requests.live, true);
  assert.equal(JSON.stringify(store.snapshot()).includes(SECRET.cursor), false);
});

test('snapshot required makes the route stream take a new snapshot', async () => {
  let snapshots = 0;
  let streams = 0;
  const fake = await listen((req, res) => {
    const url = new URL(req.url, 'http://magpie.local');
    if (url.pathname === '/v1/magpie/route-events/snapshot') {
      snapshots += 1;
      const cursor = snapshots === 1 ? 'stale' : 'epoch:2';
      sendJson(res, 200, {
        cursor,
        active: 1,
        routes: [{ id: 'abc', phase: 'attempt', agent: 'demo-agent', attempt: 1, fallback: false, model: 'demo-model', provider: 'demo' }],
      });
      return;
    }
    if (url.pathname !== '/v1/magpie/route-events') {
      sendJson(res, 404, { error: 'missing' });
      return;
    }
    streams += 1;
    if (streams === 1) {
      sendJson(res, 409, { error: 'snapshot_required', snapshot: '/v1/magpie/route-events/snapshot' });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: heartbeat\ndata: {}\n\n');
  });
  const store = new Store();
  const app = await startApp(
    { WATCH_TOKEN: 'test-token', WATCH_ADDR: '127.0.0.1:0', MAGPIE_URL: fake.url },
    { store, collector: { sleepFn: (_ms, signal) => sleep(0, signal) } },
  );
  try {
    await waitFor(() => snapshots >= 2 && streams >= 2 && store.routesView().items.some((route) => route.id === 'abc'));
    assert.equal(store.status.routes, 'ok');
  } finally {
    app.close();
    fake.close();
  }
});

test('a reset cancels the upstream route stream before reconnecting', async () => {
  let streamClosed = false;
  const fake = await listen((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: reset\ndata: {"error":"snapshot_required"}\n\n');
    res.on('close', () => {
      streamClosed = true;
    });
  });
  const client = new MagpieClient(fake.url);
  try {
    await assert.rejects(
      client.routeEvents('epoch:1', undefined, (event) => event.event === 'reset' ? 'reset' : undefined),
      (error) => error instanceof MagpieError && error.code === 'snapshot_required',
    );
    await waitFor(() => streamClosed, 1000);
  } finally {
    fake.close();
  }
});

test('the public API requires the token and does not leak magpie fields', async () => {
  const seenHeaders = [];
  const summary = (period, calls) => ({
    period,
    since: '2026-12-10T00:00:00+08:00',
    calls,
    input: 10,
    output: 2,
    path: SECRET.path,
    accounts: [{ account: SECRET.account, id: SECRET.email }],
    sessions: [{ id: SECRET.session }],
    callerKeys: [{ callerKeyName: SECRET.key }],
    agents: [{ id: 'demo-agent', calls, name: SECRET.account }],
    models: [{ provider: 'demo', model: 'demo-model', calls, host: SECRET.host, id: SECRET.host }],
    providers: [{ provider: 'demo', calls, name: SECRET.account }],
    series: [{ label: '00', time: '2026-12-10T00:00:00+08:00', calls }],
  });
  const fake = await listen((req, res) => {
    seenHeaders.push(req.headers);
    const url = new URL(req.url, 'http://magpie.local');
    if (url.pathname === '/v1/models') {
      sendJson(res, 200, {
        data: [{
          id: 'demo-model',
          context_window: 272000,
          max_input_tokens: 200000,
          max_output_tokens: 8000,
          pricing: { secret: SECRET.key },
          owned_by: SECRET.account,
        }],
      });
      return;
    }
    if (url.pathname === '/v1/magpie/route-events/snapshot') {
      sendJson(res, 200, {
        cursor: SECRET.routeCursor,
        active: 1,
        routes: [{
          id: '10',
          time: '2026-12-10T01:02:03.000Z',
          agent: 'demo-agent',
          provider: 'demo',
          model: 'demo-model',
          attempt: 1,
          fallback: false,
          phase: 'started',
          folder: SECRET.path,
        }],
      });
      return;
    }
    if (url.pathname === '/v1/magpie/route-events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': hold\n\n');
      return;
    }
    if (url.pathname === '/v1/magpie/concurrency') {
      sendJson(res, 200, {
        object: 'concurrency',
        requests: 2,
        waiting: 1,
        tools: 3,
        active: [{ session: SECRET.session }],
        data: { secret: SECRET.key },
        keys: { id: SECRET.key },
      });
      return;
    }
    if (url.pathname === '/v1/magpie/usage/requests') {
      const period = url.searchParams.get('period');
      if (period) {
        // 汇总改用请求账本：合计与 series 在顶层。
        sendJson(res, 200, summary(period, period === 'today' ? 53 : 7));
        return;
      }
      assert.equal(url.searchParams.get('cursor'), 'now');
      sendJson(res, 200, {
        rows: [{
          id: 'rowabc123',
          seq: 7,
          origin: 'gateway',
          t: '2026-12-10T01:02:03Z',
          agent: 'demo-agent',
          provider: 'demo',
          model: 'demo-model',
          req: 'demo-model',
          served: 'demo-served',
          in: 11,
          out: 4,
          cache_read: 8,
          reasoning: 1,
          ms: 20,
          ttft_ms: 5,
          status: 500,
          route_id: 36,
          err: SECRET.error,
          session: SECRET.session,
          host: SECRET.host,
          providerAccount: SECRET.account,
          original_ids: { session_id: SECRET.session, request_id: SECRET.key },
          ep: SECRET.path,
          access: SECRET.key,
        }],
        deleted: [],
        next_cursor: SECRET.cursor,
        has_more: false,
      });
      return;
    }
    if (url.pathname === '/v1/magpie/trace') {
      sendJson(res, 200, {
        object: 'trace',
        pid: 1,
        routes: [
          {
            id: 36,
            done: false,
            model: 'demo-model',
            session: SECRET.session,
            folder: SECRET.path,
            error: SECRET.error,
            prompt: {
              tokens: 1000,
              window: 0,
              parts: [
                { kind: 'text', text: SECRET.prompt, tokens: 1000 },
                { kind: 'system', text: SECRET.prompt, tokens: 600, items: [{ name: SECRET.path, tokens: 600 }] },
                { kind: 'results', tokens: 400 },
              ],
            },
            tries: [{ id: 'seat-1', model: 'demo-model', error: SECRET.error }],
            order: [{ id: 'seat-1', model: 'demo-model', who: 'desk-account', user: SECRET.email, kind: 'account' }],
          },
          {
            id: 35,
            done: true,
            prompt: { tokens: 9, window: 10, parts: [{ text: SECRET.prompt }] },
          },
        ],
      });
      return;
    }
    if (url.pathname === '/v1/magpie/quotas') {
      sendJson(res, 200, {
        object: 'list',
        data: [
          {
            provider: 'grok',
            user: SECRET.email,
            error: SECRET.error,
            windows: [{ name: '7 days', used: 33, remaining: 67, resetsAt: '2026-12-18T08:00:00Z' }],
          },
          {
            provider: 'opencode-go',
            windows: [
              { name: '5 hours', used: 0, remaining: 100 },
              { name: '7 days', used: 9, remaining: 91 },
              { name: 'Month', used: 51, remaining: 49 },
            ],
          },
        ],
      });
      return;
    }
    sendJson(res, 404, { error: { code: 'missing', message: SECRET.error } });
  });
  const app = await startApp({
    WATCH_TOKEN: 'test-token',
    WATCH_ADDR: '127.0.0.1:0',
    MAGPIE_URL: fake.url,
    WATCH_ALLOW_ORIGIN: 'https://dash.example',
  });
  try {
    const open = await fetch(app.url + '/healthz');
    assert.equal(open.status, 200);
    assert.deepEqual(await open.json(), { ok: true });
    const denied = await fetch(app.url + '/api/snapshot');
    assert.equal(denied.status, 401);
    const wrong = await fetch(app.url + '/api/snapshot', { headers: { authorization: 'Bearer wrong-token' } });
    assert.equal(wrong.status, 401);
    await waitFor(() => {
      const snap = app.store.snapshot();
      return snap.models.length === 1
        && snap.quotas?.grok?.remaining === 67
        && snap.quotas?.opencodeGo?.rows?.length === 3
        && snap.usage.summaries.today?.calls === 53
        && snap.usage.summaries['7d']
        && snap.usage.summaries['30d']
        && snap.usage.summaries.all
        && snap.usage.requests.rows.length === 1
        && snap.routes.active === 1
        && snap.context[0]?.window === 272000
        && snap.concurrency.requests === 2;
    });
    const headers = { authorization: 'Bearer test-token' };
    const headerToken = await fetch(app.url + '/api/models', { headers: { 'x-watch-token': 'test-token' } });
    assert.equal(headerToken.status, 200);
    const paths = ['/api/snapshot', '/api/routes', '/api/context', '/api/concurrency', '/api/models', '/api/quotas', '/api/usage', '/api/usage/requests'];
    const bodies = [];
    for (const path of paths) {
      const response = await fetch(app.url + path, { headers });
      assert.equal(response.status, 200, path);
      bodies.push(await response.text());
    }
    const events = await fetch(app.url + '/api/events', { headers });
    assert.equal(events.status, 200);
    const reader = events.body.getReader();
    const decoder = new TextDecoder();
    let streamed = '';
    while (!streamed.includes('\n\n')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      streamed += decoder.decode(chunk.value, { stream: true });
    }
    await reader.cancel();
    assert.match(streamed, /^event: snapshot\n/);
    bodies.push(streamed);
    const encoded = bodies.join('\n');
    for (const secret of Object.values(SECRET)) assert.equal(encoded.includes(secret), false, 'secret leaked');
    const snapshot = JSON.parse(bodies[0]);
    assert.equal(snapshot.usage.summaries.today.calls, 53);
    assert.equal(snapshot.models[0].context_window, 272000);
    assert.equal(snapshot.context[0].id, '10');
    assert.equal(snapshot.context[0].tokens, 1000);
    assert.deepEqual(snapshot.context[0].parts, [
      { kind: 'system', tokens: 600 },
      { kind: 'results', tokens: 400 },
    ]);
    assert.equal(snapshot.routes.items[0].account, 'desk-account');
    assert.equal(snapshot.usage.requests.rows[0].route_id, '10');
    assert.equal(snapshot.usage.requests.rows[0].failed, true);
    assert.equal(snapshot.concurrency.waiting, 1);
    assert.deepEqual(Object.keys(snapshot.concurrency).sort(), ['requests', 'tools', 'waiting']);
    assert.equal(Object.hasOwn(snapshot.usage.requests, 'next_cursor'), false);
    const forbidden = ['accounts', 'sessions', 'path', 'folder', 'prompt', 'err', 'error', 'host', 'providerAccount', 'callerKeys', 'original_ids', 'pid'];
    for (const key of forbidden) assert.equal(encoded.includes('"' + key + '"'), false, key);
    assert.equal(seenHeaders.some((item) => item.authorization || item.cookie || item['x-forwarded-for'] || item['x-api-key']), false);
  } finally {
    app.close();
    fake.close();
  }
});
