const addr = process.env.WATCH_ADDR || '0.0.0.0:3480';
const port = addr.slice(addr.lastIndexOf(':') + 1);

try {
  const response = await fetch(`http://127.0.0.1:${port}/healthz`);
  if (!response.ok) process.exit(1);
  const body = await response.json();
  if (!body || body.ok !== true) process.exit(1);
} catch {
  process.exit(1);
}