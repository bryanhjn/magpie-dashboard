const BIG_INTEGER = /"(id|route_id|seq)"\s*:\s*(-?\d{16,})/g;
const KNOWN_CODES = new Set([
  'snapshot_required',
  'cursor_expired',
  'cursor_reset',
  'cursor_invalid',
  'cursor_filter_changed',
  'unauthorized',
  'busy',
  'unreachable',
  'upstream',
]);

export class MagpieError extends Error {
  constructor(code, status = 0, retryAfterMs = 0) {
    super(code);
    this.name = 'MagpieError';
    this.code = KNOWN_CODES.has(code) ? code : 'upstream';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export function parseMagpieJson(text) {
  return JSON.parse(text.replace(BIG_INTEGER, '"$1":"$2"'));
}

export function errorCode(status, text) {
  let code = '';
  try {
    const body = JSON.parse(text);
    if (typeof body.error === 'string') code = body.error;
    else if (body.error && typeof body.error.code === 'string') code = body.error.code;
  } catch {
    code = '';
  }
  if (!/^[a-z0-9_]+$/.test(code)) code = '';
  if (code === 'snapshot_required' || status === 409) return 'snapshot_required';
  if (
    code === 'cursor_expired' ||
    code === 'cursor_reset' ||
    code === 'cursor_invalid' ||
    code === 'cursor_filter_changed'
  ) {
    return code;
  }
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 410) return 'cursor_expired';
  if (status === 503) return 'busy';
  return 'upstream';
}

function retryAfterMs(header) {
  if (!header) return 15000;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  return 15000;
}

export function parseSSEEvent(raw) {
  let event = 'message';
  let id = '';
  const data = [];
  for (const line of raw.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    const index = line.indexOf(':');
    const field = index === -1 ? line : line.slice(0, index);
    const value = index === -1 ? '' : line.slice(index + 1).replace(/^ /, '');
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
    else if (field === 'id') id = value;
  }
  if (data.length === 0 && event === 'message') return null;
  const joined = data.join('\n');
  let parsed = null;
  if (joined) {
    try {
      parsed = parseMagpieJson(joined);
    } catch {
      parsed = null;
    }
  }
  return { event, id, data: parsed };
}

export async function readSSE(body, onEvent, signal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let pendingCR = false;
  let finished = false;
  let cancelPromise = null;
  const cancel = () => {
    if (!cancelPromise) cancelPromise = reader.cancel().catch(() => {});
    return cancelPromise;
  };
  if (signal) signal.addEventListener('abort', cancel, { once: true });
  try {
    while (!signal?.aborted) {
      const { value, done } = await reader.read();
      if (done) {
        finished = true;
        return;
      }
      let chunk = decoder.decode(value, { stream: true });
      if (pendingCR) {
        chunk = '\r' + chunk;
        pendingCR = false;
      }
      if (chunk.endsWith('\r')) {
        pendingCR = true;
        chunk = chunk.slice(0, -1);
      }
      buffer += chunk.replace(/\r\n/g, '\n');
      let splitAt = buffer.indexOf('\n\n');
      while (splitAt >= 0) {
        const raw = buffer.slice(0, splitAt);
        buffer = buffer.slice(splitAt + 2);
        const parsed = parseSSEEvent(raw);
        if (parsed) {
          const action = onEvent(parsed);
          if (action === 'reset') throw new MagpieError('snapshot_required', 409);
        }
        splitAt = buffer.indexOf('\n\n');
      }
    }
  } finally {
    if (signal) signal.removeEventListener('abort', cancel);
    if (!finished || cancelPromise) await cancel();
    reader.releaseLock();
  }
}

export class MagpieClient {
  constructor(baseUrl, options = {}) {
    this.baseUrl = String(baseUrl || '').replace(/\/$/, '');
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 8000;
  }

  routeSnapshot() {
    return this.getJson('/v1/magpie/route-events/snapshot');
  }

  concurrency() {
    return this.getJson('/v1/magpie/concurrency');
  }

  models() {
    return this.getJson('/v1/models');
  }

  trace() {
    return this.getJson('/v1/magpie/trace');
  }

  // 账号额度。和 trace 一样只从回环地址读，不在容器外直接问供应商。
  quotas() {
    return this.getJson('/v1/magpie/quotas', 20000);
  }

  // 请求账本：包含其他电脑同步来的调用，概览汇总只有本机。
  usageLedger(period) {
    return this.getJson('/v1/magpie/usage/requests?period=' + encodeURIComponent(period) + '&limit=1');
  }

  usageRequests(cursor) {
    return this.getJson('/v1/magpie/usage/requests?cursor=' + encodeURIComponent(cursor));
  }

  async getJson(path, timeoutMs = this.timeoutMs) {
    const response = await this.request(path, undefined, timeoutMs);
    const text = await response.text();
    if (!response.ok) {
      const code = errorCode(response.status, text);
      const retry = code === 'busy' ? retryAfterMs(response.headers.get('retry-after')) : 0;
      throw new MagpieError(code, response.status, retry);
    }
    try {
      return parseMagpieJson(text);
    } catch {
      throw new MagpieError('upstream', response.status);
    }
  }

  async routeEvents(cursor, signal, onEvent) {
    const response = await this.request(
      '/v1/magpie/route-events?after=' + encodeURIComponent(cursor),
      signal,
      0,
    );
    if (!response.ok) {
      const text = await response.text();
      throw new MagpieError(errorCode(response.status, text), response.status);
    }
    if (!response.body) throw new MagpieError('upstream', response.status);
    await readSSE(response.body, onEvent, signal);
  }

  async request(path, signal, timeoutMs) {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      return await this.fetchImpl(this.baseUrl + path, {
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
        headers: { accept: path.includes('route-events?') ? 'text/event-stream' : 'application/json' },
      });
    } catch {
      throw new MagpieError('unreachable', 0);
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }
}
