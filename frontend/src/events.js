export function consumeEvents(buffer, onEvent) {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const rest = parts.pop() ?? '';
  for (const block of parts) {
    if (!block.trim()) continue;
    let event = 'message';
    const data = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length === 0) continue;
    try {
      onEvent(event, JSON.parse(data.join('\n')));
    } catch {
      onEvent(event, null);
    }
  }
  return rest;
}

export function applyWatchEvent(state, type, data) {
  const current = state || emptyState();
  if (!data) return current;
  if (type === 'snapshot') {
    const next = { ...emptyState(), ...data, routeLog: current.routeLog || [] };
    return applyContext(next, data.context || []);
  }
  if (type === 'routes') return { ...current, routes: data };
  if (type === 'route') return applyRoute(current, data);
  if (type === 'concurrency') return { ...current, concurrency: data };
  if (type === 'context') return applyContext(current, data);
  if (type === 'models') return { ...current, models: data };
  if (type === 'quotas') return { ...current, quotas: data };
  if (type === 'status') return { ...current, status: data };
  if (type === 'fx') return { ...current, fx: data };
  if (type === 'usage') return applyUsage(current, data);
  return current;
}

function emptyState() {
  return {
    time: '',
    routes: { active: 0, items: [], recent: [] },
    context: [],
    concurrency: { requests: 0, waiting: 0, tools: 0 },
    usage: { summaries: {}, requests: { rows: [], deleted: [], gap: false, live: false } },
    models: [],
    quotas: null,
    status: {},
    fx: null,
    contextByRoute: {},
    routeLog: [],
  };
}

function applyRoute(state, data) {
  const items = [...(state.routes?.items || [])];
  const route = data.route;
  const index = items.findIndex((item) => item.id === route?.id);
  if (data.removed) {
    if (index >= 0) items.splice(index, 1);
  } else if (route?.id) {
    if (index >= 0) items[index] = route;
    else items.unshift(route);
  }
  let recent = state.routes?.recent || [];
  if (data.removed && route?.id) {
    const snapshot = (state.context || []).find((item) => item.id === route.id) || state.contextByRoute?.[route.id];
    recent = [{ ...route, context: snapshot || null }, ...recent.filter((item) => item.id !== route.id)].slice(0, 8);
  } else if (route?.id) {
    recent = recent.filter((item) => item.id !== route.id);
  }
  const routeLog = [{ at: new Date().toISOString(), ...data }, ...(state.routeLog || [])].slice(0, 40);
  return {
    ...state,
    routes: { active: data.active ?? items.length, items, recent },
    routeLog,
  };
}

function applyContext(state, list) {
  const contextByRoute = { ...(state.contextByRoute || {}) };
  for (const item of list || []) {
    if (item?.id) contextByRoute[item.id] = item;
  }
  return { ...state, context: list, contextByRoute };
}

function applyUsage(state, data) {
  const previous = state.usage || { summaries: {}, requests: { rows: [], deleted: [], gap: false, live: false } };
  const summaries = { ...previous.summaries, ...(data.summaries || {}) };
  let requests = previous.requests;
  if (data.requests) {
    const incoming = data.requests.rows || [];
    const incomingIds = new Set(incoming.map((row) => row.id));
    const deletedIds = new Set((data.requests.deleted || []).map((item) => item.id));
    const rows = [
      ...incoming,
      ...(requests.rows || []).filter((row) => !deletedIds.has(row.id) && !incomingIds.has(row.id)),
    ].slice(0, 200);
    requests = {
      rows,
      deleted: [...(data.requests.deleted || []), ...(requests.deleted || [])].slice(0, 50),
      gap: Boolean(data.requests.gap),
      live: Boolean(data.requests.live),
    };
  }
  return { ...state, usage: { summaries, requests } };
}
