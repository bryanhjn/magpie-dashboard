export function parseAddr(addr) {
  if (typeof addr !== 'string') return null;
  const index = addr.lastIndexOf(':');
  if (index <= 0) return null;
  const host = addr.slice(0, index);
  const port = Number(addr.slice(index + 1));
  if (!host || !Number.isInteger(port) || port < 0 || port > 65535) return null;
  return { host, port };
}

export function loadConfig(env = process.env) {
  const token = env.WATCH_TOKEN;
  if (typeof token !== 'string' || token.trim() === '') {
    throw Object.assign(new Error('WATCH_TOKEN is required'), { code: 'config' });
  }
  const addr = env.WATCH_ADDR || '0.0.0.0:3480';
  const parsed = parseAddr(addr);
  if (!parsed) {
    throw Object.assign(new Error('WATCH_ADDR is invalid'), { code: 'config' });
  }
  const magpieUrl = String(env.MAGPIE_URL || 'http://127.0.0.1:3425').replace(/\/$/, '');
  const allowOrigin = typeof env.WATCH_ALLOW_ORIGIN === 'string' && env.WATCH_ALLOW_ORIGIN
    ? env.WATCH_ALLOW_ORIGIN
    : '*';
  const fxRate = Number(env.WATCH_FX_RATE);
  const fxUrl = typeof env.WATCH_FX_URL === 'string' && env.WATCH_FX_URL.trim()
    ? env.WATCH_FX_URL.trim()
    : '';
  return {
    token,
    addr,
    host: parsed.host,
    port: parsed.port,
    magpieUrl,
    allowOrigin,
    fxRate: Number.isFinite(fxRate) && fxRate > 0 ? fxRate : 0,
    fxUrl,
  };
}
