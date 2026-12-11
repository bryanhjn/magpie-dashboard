import { useEffect, useMemo, useRef, useState } from 'react';
import { GlassBadge } from '@/components/liquid-glass/glass-badge';
import { GlassCard } from '@/components/liquid-glass/glass-card';
import { GlassLens } from '@/components/liquid-glass/glass-lens';
import { applyWatchEvent, consumeEvents } from './events.js';

const FLOW = [
  ['started', '开始'],
  ['attempt', '请求中'],
  ['responding', '响应中'],
  ['attempt_done', '换路'],
];

const PHASE_LABELS = {
  started: '开始',
  attempt: '请求中',
  responding: '响应中',
  attempt_done: '换路',
  done: '完成',
  dropped: '已丢弃',
};


export function App() {
  const { baseUrl, token, sameOrigin } = pickTarget(window.WATCH_CONFIG || {});
  const [state, setState] = useState(null);
  const [link, setLink] = useState(sameOrigin || (baseUrl && token) ? 'connecting' : 'missing');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!sameOrigin && (!baseUrl || !token)) return undefined;
    let stopped = false;
    let controller;
    async function connect() {
      while (!stopped) {
        controller = new AbortController();
        try {
          setLink('connecting');
          setError('');
          const response = await fetch(baseUrl + '/api/events', {
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
            signal: controller.signal,
          });
          if (!response.ok || !response.body) throw new Error('HTTP ' + response.status);
          setLink('open');
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          while (!stopped) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });
            buffer = consumeEvents(buffer, (type, data) => {
              if (type !== 'heartbeat' && data) setState((previous) => applyWatchEvent(previous, type, data));
            });
          }
          if (!stopped) setLink('closed');
        } catch (caught) {
          if (stopped || caught.name === 'AbortError') return;
          setLink('error');
          setError(caught.message || '连接失败');
        }
        if (stopped) return;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
    connect();
    return () => {
      stopped = true;
      controller?.abort();
    };
  }, [baseUrl, token, sameOrigin]);

  const context = useMemo(() => {
    const map = new Map();
    for (const item of state?.context || []) map.set(item.id, item);
    return map;
  }, [state]);
  const routes = useMemo(
    () => [...(state?.routes?.items || [])].sort((a, b) => String(b.time || '').localeCompare(String(a.time || ''))),
    [state],
  );
  const today = tokenParts(state?.usage?.summaries?.today);
  const fxRate = state?.fx?.cny_per_usd;
  const recent = (state?.usage?.requests?.rows || []).slice(0, 30);
  const problems = problemList(state?.status, link);
  const lastRoute = (state?.routes?.recent || [])[0] || null;

  return (
    <div className="relative min-h-screen text-neutral-900 dark:text-white">
      <PageBackdrop />
      <main className="relative z-10 mx-auto grid max-w-6xl gap-6 px-5 py-8 min-[900px]:grid-cols-[minmax(0,1fr)_19rem]">
        {problems.length > 0 && (
          <p className="rounded-2xl bg-amber-100 px-4 py-3 text-sm text-amber-950 min-[900px]:col-span-2 dark:bg-black/35 dark:text-amber-100">
            {problems.join(' · ')}
            {error ? ` ${error}` : ''}
          </p>
        )}

        <section className="flex flex-col gap-4" aria-label="在途路由">
          {routes.length > 0 ? (
            <LiveRoutes routes={routes} context={context} />
          ) : lastRoute ? (
            <RouteCard route={lastRoute} context={null} last />
          ) : (
            <GlassCard blur={1} className="flex-1 rounded-[28px] p-6">
              <p className="text-lg">现在没有在途请求</p>
            </GlassCard>
          )}
        </section>

        <GlassCard blur={1} className="h-fit rounded-[28px] p-6" role="group" aria-label="今天的 token">
          <p className="text-sm text-neutral-500 dark:text-white/70">今天</p>
          <div className="mt-2 flex items-end gap-1.5">
            <p className="text-4xl font-semibold tracking-tight whitespace-nowrap tabular-nums">{formatTokens(today.total)}</p>
            <span className="shrink-0 pb-1 text-xs whitespace-nowrap text-neutral-500 dark:text-white/55">含缓存</span>
          </div>
          <dl className="mt-5 flex flex-wrap gap-x-5 gap-y-3 text-sm">
            <Stat label="输入" value={today.input} />
            <Stat label="输出" value={today.output} />
            <Stat label="读缓存" value={today.cacheRead} />
          </dl>
          <p className="mt-4 text-sm text-neutral-500 dark:text-white/70">
            {formatCount(today.calls)} 次 · 费用 {formatCost(today.cost, fxRate)}
          </p>
          <div className="mt-5">
            <HourBars points={today.series} />
          </div>
        </GlassCard>

        <GlassCard blur={1} className="rounded-[28px] p-5 min-[900px]:col-span-2">
          <h2 className="text-sm font-semibold text-neutral-800 dark:text-white/85">近期调用</h2>
          <div className="mt-4 overflow-x-auto">
              {recent.length === 0 ? (
                <p className="text-sm text-neutral-500 dark:text-white/60">这次启动之后还没有新完成的调用</p>
              ) : (
                <table className="w-full min-w-[46rem] border-separate border-spacing-y-2 text-left text-sm">
                  <thead className="text-neutral-500 dark:text-white/50">
                    <tr>
                      <th className="font-medium">时间</th>
                      <th className="font-medium">模型</th>
                      <th className="font-medium">输入</th>
                      <th className="font-medium">输出</th>
                      <th className="font-medium">缓存</th>
                      <th className="font-medium">耗时</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map((row) => (
                      <tr key={row.id} className="text-neutral-800 dark:text-white/85">
                        <td className="pr-4 whitespace-nowrap">{formatTime(row.time)}</td>
                        <td className="pr-4">
                          <span className={row.failed ? 'text-rose-700 dark:text-rose-200' : ''}>{row.model || row.served || '—'}</span>
                          <span className="ml-2 text-neutral-400 dark:text-white/45">{row.provider || ''}</span>
                        </td>
                        <td className="pr-4 tabular-nums">{formatTokens(row.input)}</td>
                        <td className="pr-4 tabular-nums">{formatTokens(row.output)}</td>
                        <td className="pr-4 tabular-nums">{formatTokens((row.cache_read || 0) + (row.cache_write || 0))}</td>
                        <td className="whitespace-nowrap">{formatMs(row.ms) || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
          </div>
        </GlassCard>
      </main>
    </div>
  );
}

const GRID_CELL = 40;

function pickTarget(config) {
  const host = window.location.hostname;
  const onThisMachine = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  const preferred = config.baseUrl === 'auto'
    ? (onThisMachine ? config.local : config.remote) || {}
    : config;
  // sameOrigin: the page is served by the dashboard container, which proxies
  // /api to the companion service and adds the token itself.
  if (preferred.sameOrigin) return { baseUrl: '', token: '', sameOrigin: true };
  return {
    baseUrl: String(preferred.baseUrl || '').replace(/\/$/, ''),
    token: String(preferred.token || ''),
    sameOrigin: false,
  };
}

// 固定的方格线底图。用 canvas 而不是 CSS 渐变平铺：取景时超过 400 个平铺块会被
// 整个丢掉，玻璃里就看不见线。fixed 让它不随内容滚动。
function PageBackdrop() {
  const canvasRef = useRef(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let queued = 0;
    const paint = () => {
      queued = 0;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const nextWidth = Math.round(width * ratio);
      const nextHeight = Math.round(height * ratio);
      if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
        canvas.width = nextWidth;
        canvas.height = nextHeight;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = document.documentElement.classList.contains('dark')
        ? 'rgba(255, 255, 255, 0.22)'
        : 'rgba(0, 0, 0, 0.25)';
      for (let x = 0; x < width; x += GRID_CELL) ctx.fillRect(x, 0, 1, height);
      for (let y = 0; y < height; y += GRID_CELL) ctx.fillRect(0, y, width, 1);
    };
    const schedule = () => {
      if (!queued) queued = requestAnimationFrame(paint);
    };
    schedule();
    const resize = new ResizeObserver(schedule);
    resize.observe(canvas);
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => {
      resize.disconnect();
      theme.disconnect();
      if (queued) cancelAnimationFrame(queued);
    };
  }, []);
  return <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 h-full w-full" />;
}

// 顶栏已经去掉，切换按钮以后放到别处时直接用这个 hook。
export function useTheme() {
  const [theme, setTheme] = useState(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'));
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('magpie-theme', theme);
    } catch {
      // The page still switches when storage is blocked.
    }
  }, [theme]);
  return [theme, setTheme];
}

function Stat({ label, value }) {
  return (
    <div>
      <dt className="text-neutral-500 dark:text-white/55">{label}</dt>
      <dd className="mt-0.5 tabular-nums">{formatTokens(value)}</dd>
    </div>
  );
}

function LiveRoutes({ routes, context }) {
  const [picked, setPicked] = useState(null);
  const selectedId = routes.some((route) => route.id === picked) ? picked : routes[0].id;
  const route = routes.find((item) => item.id === selectedId) || routes[0];
  return (
    <RouteCard
      route={route}
      context={context.get(route.id)}
      tabs={routes.length > 1 ? <RouteTabs routes={routes} value={selectedId} onChange={setPicked} /> : null}
    />
  );
}

function RouteTabs({ routes, value, onChange }) {
  return (
    <div
      data-glass-host=""
      role="tablist"
      aria-label="在途请求"
      className="relative isolate inline-flex max-w-full flex-wrap items-center gap-1 rounded-full bg-black/[0.05] p-1 dark:bg-white/[0.08]"
    >
      <GlassLens value={value} />
      {routes.map((route, index) => {
        const selected = route.id === value;
        return (
          <button
            key={route.id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(route.id)}
            className={`relative inline-flex h-7 shrink-0 cursor-pointer items-center justify-center rounded-full px-3 text-xs font-semibold whitespace-nowrap transition-colors duration-200 outline-none select-none focus-visible:ring-2 focus-visible:ring-[#3291FF] ${
              selected
                ? 'text-neutral-900 dark:text-white [[data-glass-traveling]_&]:text-neutral-500 dark:[[data-glass-traveling]_&]:text-neutral-400'
                : 'text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white'
            }`}
          >
            {selected && (
              <span
                aria-hidden
                data-glass-highlight=""
                className="absolute inset-0 rounded-full bg-white [[data-glass-moving]_&]:opacity-0 dark:bg-neutral-700"
              />
            )}
            <span className="relative z-20">请求 {index + 1}</span>
          </button>
        );
      })}
    </div>
  );
}

function RouteCard({ route, context, last = false, tabs = null }) {
  const shown = context || route.context || null;
  const ratio = typeof shown?.ratio === 'number' ? shown.ratio : null;
  const width = ratio === null ? 0 : Math.max(0, Math.min(ratio, 1)) * 100;
  const percent = ratio === null ? null : `${Math.round(ratio * 1000) / 10}%`;
  const elapsed = formatMs(route.ms);
  const firstToken = formatMs(route.ttft_ms);
  return (
    <GlassCard
      blur={1}
      className="flex-1 rounded-[28px] p-5"
      role="group"
      aria-label={route.account || route.model || route.id}
    >
      {tabs ? <div className="mb-4">{tabs}</div> : null}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-2xl font-semibold tracking-tight">{route.account || '还没落到账号'}</p>
          </div>
          <p className="mt-1 text-sm text-neutral-600 dark:text-white/75">{route.model || '—'}</p>
          <p className="mt-1 text-sm text-neutral-500 dark:text-white/55">
            {[route.provider, route.agent].filter(Boolean).join(' · ') || '—'}
          </p>
        </div>
        {!last ? (
          <GlassBadge className="w-14 shrink-0 bg-emerald-500" dotColor="#ffffff" speed={0.22}>
            实时
          </GlassBadge>
        ) : (
          <p className="text-sm whitespace-nowrap text-neutral-500 dark:text-white/55">{formatTime(route.time)}</p>
        )}
      </div>
      <Phase phase={route.phase} />
      <p className="mt-3 text-sm text-neutral-600 dark:text-white/65">
        第 {route.attempt || 1} 次
        {route.fallback ? ' · 回退' : ''}
        {route.failed ? ' · 失败' : ''}
        {elapsed ? ` · ${elapsed}` : ''}
        {firstToken ? ` · 首 token ${firstToken}` : ''}
      </p>
      {shown ? (
        <div className="mt-4">
          <div className="mb-1 flex justify-between text-sm text-neutral-600 dark:text-white/70">
            <span>上下文</span>
            <span className="tabular-nums">
              {`${formatContext(shown.tokens)} / ${formatContext(shown.window)}`}
              {percent ? ` · ${percent}` : ''}
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-black/10 dark:bg-white/15">
            <div className="h-full rounded-full bg-neutral-900 dark:bg-white" style={{ width: `${width}%` }} />
          </div>
        </div>
      ) : null}
    </GlassCard>
  );
}

function Phase({ phase }) {
  const known = FLOW.some(([id]) => id === phase);
  return (
    <div className="mt-4 flex flex-wrap gap-2 text-sm">
      {FLOW.map(([id, label]) => (
        <span
          key={id}
          className={id === phase ? 'rounded-full bg-black/8 px-2.5 py-0.5 font-medium text-neutral-900 dark:bg-white/15 dark:text-white' : 'px-2.5 py-0.5 text-neutral-400 dark:text-white/35'}
        >
          {label}
        </span>
      ))}
      {!known && phase && (
        <span className="rounded-full bg-black/8 px-2.5 py-0.5 font-medium text-neutral-900 dark:bg-white/15 dark:text-white">
          {PHASE_LABELS[phase] || phase}
        </span>
      )}
    </div>
  );
}

function HourBars({ points }) {
  const rows = (points || []).map((point) => ({
    label: point?.label || '',
    value: pointTotal(point),
  }));
  if (rows.length < 2) return null;
  const max = Math.max(...rows.map((row) => row.value), 1);
  const chart = 56;
  return (
    <div className="mt-2">
      <div className="flex items-end gap-[3px]" style={{ height: chart + 16 }} role="img" aria-label="今天按小时的用量柱状图">
        {rows.map((row, index) => {
          const share = row.value / max;
          const height = row.value > 0 ? Math.max(3, Math.round(share * chart)) : 2;
          const hour = Number(row.label);
          const showLabel = index % 3 === 0 && Number.isFinite(hour);
          return (
            <div key={row.label + '-' + index} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1 self-stretch">
              <div
                className="w-full rounded-[2px] bg-neutral-900/75 dark:bg-white/75"
                style={{ height, opacity: row.value > 0 ? 1 : 0.2 }}
                title={row.label + ' 时 · ' + formatTokens(row.value)}
              />
              <span className="h-3 text-[9px] leading-none text-neutral-400 dark:text-white/40">
                {showLabel ? row.label : ''}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function tokenParts(summary) {
  const input = numberOf(summary?.input);
  const output = numberOf(summary?.output);
  const cacheRead = numberOf(summary?.cache_read);
  const cacheWrite = numberOf(summary?.cache_write);
  const cacheUnknown = numberOf(summary?.cache_unknown);
  return {
    total: input + output + cacheRead + cacheWrite + cacheUnknown,
    input,
    output,
    cacheRead,
    cacheWrite,
    cacheUnknown,
    reasoning: numberOf(summary?.reasoning),
    calls: numberOf(summary?.calls),
    cost: numberOf(summary?.cost),
    series: summary?.series || [],
  };
}

function pointTotal(point) {
  return numberOf(point?.input) + numberOf(point?.output) + numberOf(point?.cache_read) + numberOf(point?.cache_write) + numberOf(point?.cache_unknown);
}

function numberOf(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function formatTokens(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs < 10000) return new Intl.NumberFormat('zh-CN').format(Math.round(value));
  const wan = value / 10000;
  const digits = abs >= 1000000 ? 1 : 2;
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(wan) + '万';
}

function formatContext(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1000000) {
    const millions = value / 1000000;
    return `${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: millions >= 10 ? 1 : 2 }).format(millions)}M`;
  }
  if (abs >= 1000) {
    const thousands = value / 1000;
    return `${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: thousands >= 100 ? 0 : 1 }).format(thousands)}K`;
  }
  return new Intl.NumberFormat('zh-CN').format(Math.round(value));
}

function formatCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('zh-CN').format(Math.round(value));
}

function formatCost(value, rate) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'USD' }).format(value);
  }
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(value * rate);
}

function formatMs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '';
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(1)} s`;
}

function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Asia/Shanghai',
  }).format(date);
}

function problemList(status, link) {
  const items = [];
  if (link === 'missing') items.push('在 frontend/public/config.js 填写生产环境地址和令牌');
  else if (link !== 'open') items.push(link === 'connecting' ? '正在连接' : '连接中断，正在重试');
  if (!status) return items;
  for (const [key, value] of Object.entries(status)) {
    if (key === 'fx') continue;
    if (key === 'usage_gap') {
      if (value) items.push('用量有缺口');
      continue;
    }
    if (value && value !== 'ok' && value !== 'starting') items.push(`${key} ${value}`);
  }
  return items;
}
