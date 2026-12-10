const RATE_URL = 'https://open.er-api.com/v6/latest/USD';

export const FX_FALLBACK = 7.2;

export function cnyRateOf(body) {
  const rate = body?.rates?.CNY;
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return undefined;
  return rate;
}

export async function fetchCnyPerUsd(fetchImpl = globalThis.fetch, options = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable');
  const url = typeof options.url === 'string' && options.url ? options.url : RATE_URL;
  const response = await fetchImpl(url, {
    headers: { accept: 'application/json', 'user-agent': 'magpie-watch' },
    signal: AbortSignal.timeout(options.timeoutMs || 8000),
  });
  if (!response.ok) throw new Error('fx HTTP ' + response.status);
  const rate = cnyRateOf(await response.json());
  if (!rate) throw new Error('fx has no CNY rate');
  return rate;
}
