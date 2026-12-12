import { MagpieError } from './magpie.js';
import { CURSOR_RESET } from './store.js';
import { fetchCnyPerUsd } from './fx.js';
import { FX_FALLBACK } from './fx.js';

export function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    }
    signal?.addEventListener('abort', finish, { once: true });
  });
}

function codeOf(error) {
  return error instanceof MagpieError ? error.code : 'unreachable';
}

export async function followRoutes(client, store, signal, sleepFn = sleep) {
  while (!signal.aborted) {
    try {
      const snapshot = await client.routeSnapshot();
      if (signal.aborted) return;
      store.replaceRoutes(snapshot);
      const cursor = typeof snapshot?.cursor === 'string' ? snapshot.cursor : '';
      await client.routeEvents(cursor, signal, (event) => {
        if (event.event === 'reset') return 'reset';
        if (event.event === 'route' && event.data) store.applyRouteEvent(event.data);
        return undefined;
      });
      if (signal.aborted) return;
      await sleepFn(250, signal);
    } catch (error) {
      if (signal.aborted) return;
      store.mark('routes', codeOf(error));
      await sleepFn(1000, signal);
    }
  }
}

export class Collector {
  constructor(client, store, options = {}) {
    this.client = client;
    this.store = store;
    this.sleepFn = options.sleepFn || sleep;
    this.fxRate = options.fxRate || 0;
    this.fxUrl = options.fxUrl || '';
    this.intervals = {
      concurrency: 1000,
      usage: 2000,
      summaries: 15000,
      all: 60000,
      models: 60000,
      quotas: 60000,
      trace: 1000,
      fx: 24 * 60 * 60 * 1000,
      ...(options.intervals || {}),
    };
    this.fxFetch = options.fxFetch || fetchCnyPerUsd;
    this.controller = null;
  }

  start() {
    this.controller = new AbortController();
    const signal = this.controller.signal;
    followRoutes(this.client, this.store, signal, this.sleepFn);
    this.every(() => this.pollConcurrency(), this.intervals.concurrency, signal);
    this.every(() => this.pollUsage(), this.intervals.usage, signal);
    this.every(() => this.pollSummaries(false), this.intervals.summaries, signal);
    this.every(() => this.pollSummaries(true), this.intervals.all, signal);
    this.every(() => this.pollModels(), this.intervals.models, signal);
    this.every(() => this.pollQuotas(), this.intervals.quotas, signal);
    this.every(() => this.pollTrace(), this.intervals.trace, signal);
    this.every(() => this.pollFx(), this.intervals.fx, signal);
    return () => this.stop();
  }

  stop() {
    this.controller?.abort();
  }

  every(task, ms, signal) {
    let stopped = false;
    const run = () => {
      if (stopped || signal.aborted) return;
      Promise.resolve()
        .then(task)
        .catch(() => {})
        .finally(() => {
          if (stopped || signal.aborted) return;
          const timer = setTimeout(run, ms);
          timer.unref?.();
        });
    };
    const abort = () => {
      stopped = true;
    };
    signal.addEventListener('abort', abort, { once: true });
    run();
  }

  async pollConcurrency() {
    try {
      this.store.setConcurrency(await this.client.concurrency());
    } catch (error) {
      this.store.mark('concurrency', codeOf(error));
    }
  }

  async pollUsage() {
    let cursor = this.store.usageCursor || 'now';
    try {
      let guard = 0;
      let page;
      do {
        page = await this.client.usageRequests(cursor);
        this.store.addUsagePage(page);
        cursor = typeof page?.next_cursor === 'string' && page.next_cursor ? page.next_cursor : cursor;
        guard += 1;
      } while (page?.has_more && guard < 20);
    } catch (error) {
      const code = codeOf(error);
      if (CURSOR_RESET.has(code)) {
        this.store.noteUsageGap(code);
        return;
      }
      this.store.mark('usage', code);
    }
  }

  async pollSummaries(includeAll) {
    if (this.store.summaryWaitUntil && Date.now() < this.store.summaryWaitUntil) return;
    const periods = includeAll ? ['today', '7d', '30d', 'all'] : ['today', '7d', '30d'];
    let failed = null;
    for (const period of periods) {
      try {
        // 用请求账本而不是概览汇总：账本包含其他电脑同步来的调用。
        const body = await this.client.usageLedger(period);
        this.store.setSummary(period, body);
      } catch (error) {
        failed = error;
        if (error instanceof MagpieError && error.code === 'busy') {
          this.store.noteSummaryBusy(error.retryAfterMs);
          return;
        }
      }
    }
    if (failed) this.store.mark('summaries', codeOf(failed));
  }

  async pollModels() {
    try {
      this.store.setModels(await this.client.models());
    } catch (error) {
      this.store.mark('models', codeOf(error));
    }
  }

  async pollQuotas() {
    try {
      this.store.setQuotas(await this.client.quotas());
    } catch (error) {
      this.store.mark('quotas', codeOf(error));
    }
  }

  async pollTrace() {
    try {
      this.store.setTrace(await this.client.trace());
    } catch (error) {
      this.store.mark('trace', codeOf(error));
    }
  }

  async pollFx() {
    if (this.fxRate > 0) {
      this.store.setFx(this.fxRate, 'config');
      this.store.mark('fx', 'ok');
      return;
    }
    try {
      this.store.setFx(await this.fxFetch(globalThis.fetch, { url: this.fxUrl }));
      this.store.mark('fx', 'ok');
    } catch (error) {
      this.store.mark('fx', codeOf(error));
      if (!this.store.fx) this.store.setFx(FX_FALLBACK, 'fallback');
    }
  }
}

function storeMark(store, source, code) {
  store.mark(source, code);
}
