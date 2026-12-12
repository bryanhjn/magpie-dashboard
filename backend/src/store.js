import {
  publicConcurrency,
  publicContext,
  publicGone,
  publicModel,
  publicQuotas,
  publicRoute,
  publicRouteAccount,
  publicSummary,
  publicUsageRow,
} from './redact.js';

const USAGE_KEEP = 200;
const DELETED_KEEP = 50;
const ACCOUNT_LAST_KEEP = 8;
const CURSOR_RESET = new Set([
  'cursor_expired',
  'cursor_reset',
  'cursor_invalid',
  'cursor_filter_changed',
]);

export { CURSOR_RESET };

function copyStatus(status, usageGap) {
  return { ...status, usage_gap: usageGap };
}

export class Store {
  constructor() {
    this.routes = new Map();
    this.accounts = new Map();
    this.lastRoutes = [];
    this.lastContext = new Map();
    this.routeCursor = '';
    this.context = [];
    this.concurrency = { requests: 0, waiting: 0, tools: 0 };
    this.models = [];
    this.modelWindows = new Map();
    this.quotas = null;
    this.summaries = {};
    this.usageRows = new Map();
    this.recentDeleted = [];
    this.usageCursor = 'now';
    this.usageGap = false;
    this.usageLive = false;
    this.fx = null;
    this.summaryWaitUntil = 0;
    this.status = {
      routes: 'starting',
      concurrency: 'starting',
      usage: 'starting',
      summaries: 'starting',
      models: 'starting',
      quotas: 'starting',
      trace: 'starting',
      fx: 'starting',
    };
    this.listeners = new Set();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(type, data) {
    for (const listener of this.listeners) {
      try {
        listener(type, data);
      } catch {
        // A slow client must not stop collection.
      }
    }
  }

  mark(source, code) {
    if (this.status[source] === code) return false;
    this.status[source] = code;
    this.emit('status', copyStatus(this.status, this.usageGap));
    return true;
  }


  withAccount(route) {
    if (!route?.id) return route;
    const account = this.accounts.get(route.id);
    if (!account) {
      if (!route.account) return route;
      const next = { ...route };
      delete next.account;
      return next;
    }
    if (route.account === account) return route;
    return { ...route, account };
  }

  routesView() {
    const items = [...this.routes.values()];
    return {
      active: items.length,
      items,
      recent: this.lastRoutes
        .filter((route) => !this.routes.has(route.id))
        .map((route) => ({ ...route, context: route.context || this.lastContext.get(route.id) || null })),
    };
  }

  snapshot() {
    return {
      time: new Date().toISOString(),
      routes: this.routesView(),
      context: this.context.map((item) => ({ ...item })),
      concurrency: { ...this.concurrency },
      usage: {
        summaries: this.summaries,
        requests: {
          rows: [...this.usageRows.values()].reverse(),
          deleted: this.recentDeleted.map((item) => ({ ...item })),
          gap: this.usageGap,
          live: this.usageLive,
        },
      },
      fx: this.fx ? { ...this.fx } : null,
      models: this.models.map((item) => ({ ...item })),
      quotas: this.quotas ? { ...this.quotas } : null,
      status: copyStatus(this.status, this.usageGap),
    };
  }

  replaceRoutes(snapshot) {
    const body = snapshot && typeof snapshot === 'object' ? snapshot : {};
    const next = new Map();
    const routes = Array.isArray(body.routes) ? body.routes : [];
    for (const route of routes) {
      const pub = this.withAccount(publicRoute(route));
      if (!pub?.id || pub.phase === 'done' || pub.phase === 'dropped') continue;
      next.set(pub.id, pub);
    }
    this.routes = next;
    if (typeof body.cursor === 'string') this.routeCursor = body.cursor;
    this.mark('routes', 'ok');
    this.emit('routes', this.routesView());
  }

  applyRouteEvent(event) {
    if (!event || typeof event !== 'object') return;
    const route = this.withAccount(publicRoute(event.route));
    if (!route?.id) return;
    if (typeof event.cursor === 'string') this.routeCursor = event.cursor;
    const removed = route.phase === 'done' || route.phase === 'dropped';
    if (removed) {
      this.routes.delete(route.id);
      this.rememberRoute(route);
    }
    else {
      this.routes.set(route.id, route);
      this.rememberRoute(route);
    }
    this.mark('routes', 'ok');
    this.emit('route', { route, removed, active: this.routes.size });
  }

  rememberRoute(route) {
    const last = this.lastRoutes[0];
    const context = this.lastContext.get(route.id) || null;
    if (last && last.id === route.id) {
      this.lastRoutes[0] = { ...last, ...route, context };
      return;
    }
    this.lastRoutes = [{ ...route, context }, ...this.lastRoutes.filter((item) => item.id !== route.id)].slice(0, ACCOUNT_LAST_KEEP);
  }

  setFx(rate, source = 'live') {
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return false;
    const next = { cny_per_usd: rate, source, fetched_at: new Date().toISOString() };
    const changed = !this.fx || this.fx.cny_per_usd !== next.cny_per_usd;
    this.fx = next;
    if (changed) this.emit('fx', { ...next });
    return changed;
  }

  setConcurrency(body) {
    const next = publicConcurrency(body);
    const changed = JSON.stringify(next) !== JSON.stringify(this.concurrency);
    this.concurrency = next;
    this.mark('concurrency', 'ok');
    if (changed) this.emit('concurrency', next);
  }

  setModels(body) {
    const data = body && Array.isArray(body.data) ? body.data : [];
    const models = [];
    const windows = new Map();
    for (const model of data) {
      const pub = publicModel(model);
      if (!pub?.id) continue;
      models.push(pub);
      if (pub.context_window > 0) windows.set(pub.id, pub.context_window);
    }
    this.models = models;
    this.modelWindows = windows;
    this.mark('models', 'ok');
    this.emit('models', models.map((item) => ({ ...item })));
  }

  setSummary(period, body) {
    const pub = publicSummary(body);
    if (!pub || pub.period !== period) return false;
    this.summaries = { ...this.summaries, [period]: pub };
    this.mark('summaries', 'ok');
    this.emit('usage', { summaries: { [period]: pub } });
    return true;
  }

  setTrace(body) {
    const routes = body && Array.isArray(body.routes) ? body.routes : [];
    const context = [];
    const accounts = new Map();
    const seen = new Set();
    for (const route of routes) {
      const pub = publicContext(route, this.modelWindows);
      if (pub?.id) {
        context.push(pub);
        seen.add(pub.id);
        this.lastContext.set(pub.id, pub);
      }
      const named = publicRouteAccount(route);
      if (named?.account) accounts.set(named.id, named.account);
    }
    const remembered = new Set(this.lastRoutes.map((route) => route.id));
    for (const id of this.lastContext.keys()) {
      if (!seen.has(id) && !this.routes.has(id) && !remembered.has(id)) this.lastContext.delete(id);
    }
    this.accounts = accounts;
    let routesChanged = false;
    for (const [id, route] of this.routes) {
      const next = this.withAccount(route);
      if (next !== route) {
        this.routes.set(id, next);
        this.rememberRoute(next);
        routesChanged = true;
      }
    }
    const changed = JSON.stringify(context) !== JSON.stringify(this.context);
    this.context = context;
    this.mark('trace', 'ok');
    if (changed) this.emit('context', context.map((item) => ({ ...item })));
    if (routesChanged) this.emit('routes', this.routesView());
  }

  setQuotas(body) {
    const pub = publicQuotas(body);
    this.quotas = pub;
    this.mark('quotas', 'ok');
    this.emit('quotas', { ...pub });
  }

  noteSummaryBusy(retryAfterMs) {
    const wait = Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : 15000;
    this.summaryWaitUntil = Date.now() + wait;
    this.mark('summaries', 'busy');
  }

  noteUsageGap(code) {
    this.usageCursor = 'now';
    this.usageGap = true;
    this.usageLive = false;
    this.mark('usage', code);
    this.emit('usage', { requests: { rows: [], deleted: [], gap: true, live: false } });
  }

  addUsagePage(page) {
    const body = page && typeof page === 'object' ? page : {};
    const gap = this.usageGap;
    const rows = [];
    for (const row of Array.isArray(body.rows) ? body.rows : []) {
      const pub = publicUsageRow(row);
      if (!pub?.id) continue;
      this.usageRows.delete(pub.id);
      this.usageRows.set(pub.id, pub);
      rows.push(pub);
    }
    const deleted = [];
    for (const item of Array.isArray(body.deleted) ? body.deleted : []) {
      const pub = publicGone(item);
      if (!pub) continue;
      this.usageRows.delete(pub.id);
      deleted.push(pub);
    }
    while (this.usageRows.size > USAGE_KEEP) {
      const oldest = this.usageRows.keys().next().value;
      this.usageRows.delete(oldest);
    }
    this.recentDeleted = [...deleted, ...this.recentDeleted].slice(0, DELETED_KEEP);
    if (typeof body.next_cursor === 'string' && body.next_cursor) this.usageCursor = body.next_cursor;
    this.usageGap = false;
    this.usageLive = true;
    this.mark('usage', 'ok');
    if (rows.length || deleted.length || gap) {
      this.emit('usage', { requests: { rows, deleted, gap, live: true } });
    }
  }
}
