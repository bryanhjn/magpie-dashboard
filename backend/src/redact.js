const TOTAL_KEYS = [
  'calls',
  'errors',
  'canceled',
  'retried',
  'input',
  'output',
  'cache_read',
  'cache_write',
  'cache_unknown',
  'reasoning',
  'cost',
  'timed',
  'ttft_ms',
];

const PHASES = new Set([
  'started',
  'attempt',
  'responding',
  'attempt_done',
  'done',
  'dropped',
]);

const PERIODS = new Set(['today', '7d', '30d', 'all']);

export function routeId36(value) {
  try {
    const parsed = typeof value === 'bigint' ? value : BigInt(value);
    if (parsed < 0n) return undefined;
    return parsed.toString(36);
  } catch {
    return undefined;
  }
}

export function numberOrUndefined(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
}

export function label(value, max = 160) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || text.length > max) return undefined;
  if (/[\r\n]|sk-|:\/\/|\\|@|\.\./.test(text)) return undefined;
  return text;
}

export function modelLabel(value, max = 160) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || text.length > max) return undefined;
  if (/[\r\n\s]|sk-|:\/\/|\\|\.\./.test(text)) return undefined;
  return text;
}

export function publicId(value) {
  if (typeof value !== 'string') return undefined;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) return undefined;
  return value;
}

function pickTotals(source) {
  const totals = {};
  if (!source || typeof source !== 'object') return totals;
  for (const key of TOTAL_KEYS) {
    const value = numberOrUndefined(source[key]);
    if (value !== undefined) totals[key] = value;
  }
  return totals;
}

export function accountLabel(value, max = 80) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || text.length > max) return undefined;
  if (/[\r\n]|sk-[A-Za-z0-9_-]{8,}|:\/\/|\\|\.\./.test(text)) return undefined;
  return text;
}

function seatAccount(seat) {
  if (!seat || typeof seat !== 'object') return undefined;
  return accountLabel(seat.who) || accountLabel(seat.user);
}

export function publicRouteAccount(route) {
  if (!route || typeof route !== 'object' || route.done === true) return null;
  const id = typeof route.id === 'number' || typeof route.id === 'bigint' ? routeId36(route.id) : publicId(route.id);
  if (!id) return null;
  const tries = Array.isArray(route.tries) ? route.tries : [];
  const order = Array.isArray(route.order) ? route.order : [];
  const current = tries.length ? tries[tries.length - 1] : null;
  if (!current || typeof current !== 'object' || current.id === undefined || current.id === null) return null;
  const tryId = String(current.id);
  const model = typeof current.model === 'string' ? current.model : '';
  const sameId = (seat) => seat && seat.id !== undefined && seat.id !== null && String(seat.id) === tryId;
  let seat = order.find((item) => sameId(item) && (!model || item.model === model));
  if (!seat) seat = order.find((item) => sameId(item));
  const account = seatAccount(seat);
  if (!account) return null;
  return { id, account };
}

export function publicRoute(route) {
  if (!route || typeof route !== 'object') return null;
  const id = typeof route.id === 'number' ? routeId36(route.id) : publicId(route.id);
  if (!id) return null;
  const out = { id };
  const time = label(route.time, 64);
  const agent = label(route.agent, 64);
  const provider = label(route.provider, 64);
  const model = modelLabel(route.model);
  const phase = label(route.phase, 32);
  if (time) out.time = time;
  if (agent) out.agent = agent;
  if (provider) out.provider = provider;
  if (model) out.model = model;
  const attempt = numberOrUndefined(route.attempt);
  if (attempt !== undefined) out.attempt = attempt;
  if (typeof route.fallback === 'boolean') out.fallback = route.fallback;
  if (phase && PHASES.has(phase)) out.phase = phase;
  const status = numberOrUndefined(route.status);
  if (status !== undefined) out.status = status;
  if (typeof route.failed === 'boolean') out.failed = route.failed;
  const elapsed = numberOrUndefined(route.ms);
  if (elapsed !== undefined) out.ms = elapsed;
  const ttft = numberOrUndefined(route.ttft_ms);
  if (ttft !== undefined) out.ttft_ms = ttft;
  return out;
}

export function publicContext(route, windowsByModel) {
  if (!route || typeof route !== 'object' || route.done === true) return null;
  const id = routeId36(route.id);
  if (!id) return null;
  const prompt = route.prompt && typeof route.prompt === 'object' ? route.prompt : {};
  const tokens = numberOrUndefined(prompt.tokens);
  let window = numberOrUndefined(prompt.window);
  const model = modelLabel(route.model) || '';
  if (!(window > 0) && model && windowsByModel && windowsByModel.get(model) > 0) {
    window = windowsByModel.get(model);
  }
  const knownWindow = window > 0 ? window : null;
  const ratio = tokens !== undefined && knownWindow ? tokens / knownWindow : null;
  return {
    id,
    model,
    tokens: tokens === undefined ? null : tokens,
    window: knownWindow,
    ratio,
    parts: promptParts(prompt.parts),
  };
}

// 只留分类和 token 数：Magpie 的 parts 里可能带提示词正文、文件名或路径。
const PROMPT_KINDS = new Set(['system', 'tools', 'skills', 'memory', 'files', 'results', 'chat', 'upstream']);

function promptParts(parts) {
  if (!Array.isArray(parts)) return [];
  const out = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    const kind = typeof part.kind === 'string' ? part.kind : '';
    if (!PROMPT_KINDS.has(kind)) continue;
    const tokens = numberOrUndefined(part.tokens);
    if (tokens === undefined || tokens < 0) continue;
    out.push({ kind, tokens });
  }
  return out;
}

export function publicModel(model) {
  if (!model || typeof model !== 'object') return null;
  const id = modelLabel(model.id);
  if (!id) return null;
  const out = { id };
  const contextWindow = numberOrUndefined(model.context_window);
  const maxInput = numberOrUndefined(model.max_input_tokens);
  const maxOutput = numberOrUndefined(model.max_output_tokens);
  if (contextWindow !== undefined) out.context_window = contextWindow;
  if (maxInput !== undefined) out.max_input_tokens = maxInput;
  if (maxOutput !== undefined) out.max_output_tokens = maxOutput;
  return out;
}

export function publicConcurrency(body) {
  const source = body && typeof body === 'object' ? body : {};
  return {
    requests: numberOrUndefined(source.requests) ?? 0,
    waiting: numberOrUndefined(source.waiting) ?? 0,
    tools: numberOrUndefined(source.tools) ?? 0,
  };
}

function mapRows(list, mapRow) {
  if (!Array.isArray(list)) return undefined;
  return list.map(mapRow).filter(Boolean);
}

export function publicSummary(body) {
  if (!body || typeof body !== 'object') return null;
  const period = label(body.period, 16);
  if (!period || !PERIODS.has(period)) return null;
  // 请求账本把合计放在顶层，概览放在 `summary` 里；两种形状都接受。
  const totals = body.summary && typeof body.summary === 'object' ? body.summary : body;
  const out = { period, ...pickTotals(totals) };
  const since = label(body.since, 64);
  if (since) out.since = since;
  const series = mapRows(totals.series ?? body.series, (point) => {
    if (!point || typeof point !== 'object') return null;
    const item = { ...pickTotals(point) };
    const pointLabel = label(point.label, 32);
    const time = label(point.time, 64);
    if (pointLabel) item.label = pointLabel;
    if (time) item.time = time;
    return item;
  });
  const agents = mapRows(body.agents, (agent) => {
    if (!agent || typeof agent !== 'object') return null;
    const id = label(agent.id, 64);
    if (!id) return null;
    return { id, ...pickTotals(agent) };
  });
  const models = mapRows(body.models, (model) => {
    if (!model || typeof model !== 'object') return null;
    const provider = label(model.provider, 64);
    const name = modelLabel(model.model);
    if (!provider && !name) return null;
    return { provider: provider || '', model: name || '', ...pickTotals(model) };
  });
  const providers = mapRows(body.providers, (provider) => {
    if (!provider || typeof provider !== 'object') return null;
    const name = label(provider.provider, 64);
    if (!name) return null;
    return { provider: name, ...pickTotals(provider) };
  });
  if (series) out.series = series;
  if (agents) out.agents = agents;
  if (models) out.models = models;
  if (providers) out.providers = providers;
  return out;
}

export function publicUsageRow(row) {
  if (!row || typeof row !== 'object') return null;
  const id = publicId(row.id);
  if (!id) return null;
  const status = numberOrUndefined(row.status);
  const canceled = row.canceled === true || status === 499;
  const out = { id };
  const seq = numberOrUndefined(row.seq);
  const origin = label(row.origin, 32);
  const time = label(row.t, 64);
  const agent = label(row.agent, 64);
  const provider = label(row.provider, 64);
  const model = modelLabel(row.model);
  const requested = modelLabel(row.req);
  const served = modelLabel(row.served);
  if (seq !== undefined) out.seq = seq;
  if (origin) out.origin = origin;
  if (time) out.time = time;
  if (agent) out.agent = agent;
  if (provider) out.provider = provider;
  if (model) out.model = model;
  if (requested) out.requested = requested;
  if (served) out.served = served;
  const numeric = [
    ['in', 'input'],
    ['out', 'output'],
    ['cache_read', 'cache_read'],
    ['cache_write', 'cache_write'],
    ['reasoning', 'reasoning'],
    ['ms', 'ms'],
    ['ttft_ms', 'ttft_ms'],
    ['cost', 'cost'],
  ];
  for (const [from, to] of numeric) {
    const value = numberOrUndefined(row[from]);
    if (value !== undefined) out[to] = value;
  }
  if (status !== undefined) {
    out.status = status;
    out.failed = status >= 400 && !canceled;
  }
  const effort = label(row.effort, 32);
  const kind = label(row.kind, 32);
  const stop = label(row.stop, 32);
  if (effort) out.effort = effort;
  if (kind) out.kind = kind;
  if (stop) out.stop = stop;
  if (row.route_id !== undefined && row.route_id !== null && row.route_id !== '') {
    const routeId = routeId36(row.route_id);
    if (routeId) out.route_id = routeId;
  }
  return out;
}

export function publicGone(item) {
  if (!item || typeof item !== 'object') return null;
  const id = publicId(item.id);
  if (!id) return null;
  const out = { id };
  const seq = numberOrUndefined(item.seq);
  if (seq !== undefined) out.seq = seq;
  return out;
}
