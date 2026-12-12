import { useEffect, useMemo, useRef, useState } from 'react';
import { GlassBadge } from '@/components/liquid-glass/glass-badge';
import { GlassCard } from '@/components/liquid-glass/glass-card';
import { GlassLens } from '@/components/liquid-glass/glass-lens';
import { applyWatchEvent, consumeEvents } from './events.js';

const FLOW = [
  ['started', '开始'],
  ['attempt', '请求中'],
  ['responding', '响应中'],
  ['done', '完成'],
];

const PHASE_LABELS = {
  started: '开始',
  attempt: '请求中',
  responding: '响应中',
  attempt_done: '请求中',
  done: '完成',
  dropped: '已丢弃',
};

// 「换路」只是上一次尝试结束、下一次还没发出，对外仍算「请求中」。
function normalizePhase(phase) {
  return phase === 'attempt_done' ? 'attempt' : phase;
}

// 从 from 到 to 需要依次经过的阶段，未知阶段直接跳过去。
function phasePath(from, to) {
  const start = FLOW.findIndex(([id]) => id === from);
  const end = FLOW.findIndex(([id]) => id === to);
  if (start < 0 || end < 0 || end <= start) return end === start ? [] : [to];
  return FLOW.slice(start + 1, end + 1).map(([id]) => id);
}

// 每个阶段至少停留这么久，透镜动画播完再进下一个。
const PHASE_STEP_MIN = 700;

// 已经结束的阶段不需要再播放入场动画。
function isSettled(phase) {
  return phase === 'done' || phase === 'dropped';
}

const PERIODS = [
  ['today', '今天'],
  ['7d', '7天'],
  ['30d', '30天'],
  ['all', '全部'],
];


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
  const [period, setPeriod] = useState('today');
  const summary = tokenParts(state?.usage?.summaries?.[period]);
  const fxRate = state?.fx?.cny_per_usd;
  const recent = (state?.usage?.requests?.rows || []).slice(0, 30);
  const problems = problemList(state?.status, link);
  const lastRoute = (state?.routes?.recent || [])[0] || null;

  return (
    <div className="relative min-h-screen text-neutral-900 dark:text-white">
      <PageBackdrop />
      <main className="relative z-10 mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-3 p-3 min-[900px]:grid-cols-[minmax(0,1fr)_16rem]">
        {problems.length > 0 && (
          <p className="rounded-2xl bg-amber-100 px-4 py-3 text-sm text-amber-950 min-[900px]:col-span-2 dark:bg-black/35 dark:text-amber-100">
            {problems.join(' · ')}
            {error ? ` ${error}` : ''}
          </p>
        )}

        <section className="grid grid-cols-1 gap-3 min-[900px]:grid-cols-3" aria-label="在途路由">
          <div className="flex min-w-0 flex-col gap-3 min-[900px]:col-span-2">
            {routes.length > 0 || lastRoute ? (
              <LiveRoutes routes={routes} context={context} fallback={lastRoute} />
            ) : (
              <GlassCard blur={1} className="flex-1 rounded-[28px] p-5">
                <p className="text-lg">现在没有在途请求</p>
              </GlassCard>
            )}
          </div>
          <QuotaCard quotas={state?.quotas} />
        </section>

        <GlassCard blur={1} className="h-full rounded-[28px] px-4 pt-4 pb-3" role="group" aria-label="今天的 token">
          <div className="flex justify-center">
            <PeriodTabs value={period} onChange={setPeriod} />
          </div>
          <div className="mt-2 flex items-end justify-between gap-2">
            <p className="min-w-0 text-4xl font-semibold tracking-tight whitespace-nowrap tabular-nums"><TokenText value={summary.total} /></p>
            <span className="shrink-0 translate-y-[4px] text-lg whitespace-nowrap tabular-nums text-neutral-500 dark:text-white/70">
              {formatCost(summary.cost, fxRate)}
            </span>
          </div>
          <dl className="mt-3 grid grid-cols-4 gap-x-2 text-sm">
            <Stat label="输入" value={summary.input} />
            <Stat label="输出" value={summary.output} />
            <Stat label="读缓存" value={summary.cacheRead} />
            <Stat label="命中率" text={formatHitRate(summary.hitRate)} />
          </dl>
          <div className="mt-3">
            <UsageBars points={summary.series} period={period} />
          </div>
        </GlassCard>

        <GlassCard blur={1} className="rounded-[28px] p-4 min-[900px]:col-span-2">
          <h2 className="text-sm font-semibold text-neutral-800 dark:text-white/85">近期调用</h2>
          <div className="mt-2 overflow-x-auto">
              {recent.length === 0 ? (
                <p className="text-sm text-neutral-500 dark:text-white/60">这次启动之后还没有新完成的调用</p>
              ) : (
                <table className="w-full min-w-[40rem] border-separate border-spacing-y-1 text-left text-sm">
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
                          <span className={row.failed ? 'text-rose-700 dark:text-rose-200' : ''}>{formatModel(row.model || row.served)}</span>
                          <span className="ml-2 text-neutral-400 dark:text-white/45">{formatModel(row.provider)}</span>
                        </td>
                        <td className="pr-4 tabular-nums"><TokenText value={row.input} unitClassName="font-normal" /></td>
                        <td className="pr-4 tabular-nums"><TokenText value={row.output} unitClassName="font-normal" /></td>
                        <td className="pr-4 tabular-nums"><TokenText value={(row.cache_read || 0) + (row.cache_write || 0)} unitClassName="font-normal" /></td>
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

const GRID_CELL = 28;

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

function Stat({ label, value, text }) {
  return (
    <div>
      <dt className="text-[11px] leading-5 text-neutral-500 dark:text-white/55">{label}</dt>
      <dd className="mt-0.5 text-[16px] leading-5 whitespace-nowrap tabular-nums">{text ?? <TokenText value={value} unitClassName="font-normal" />}</dd>
    </div>
  );
}

// 路由卡右侧的账号额度：Grok / Trae CN / Copilot 三组五行，组间细线分隔。
function QuotaCard({ quotas }) {
  const grok = quotas?.grok || null;
  const trae = quotas?.trae || null;
  const copilot = quotas?.copilot || null;
  // 固定两行：两个 Trae CN 账号，缺一个也用占位行补齐，卡片高度不跳。
  const accounts = [0, 1].map((index) => trae?.rows?.[index] || null);
  return (
    <GlassCard
      blur={1}
      className="hidden h-full flex-col rounded-[28px] p-4 min-[900px]:flex"
      role="group"
      aria-label="账号额度"
    >
      <div className="flex flex-1 flex-col justify-between">
        <QuotaGrok grok={grok} />
        <div className="h-px bg-black/[0.08] dark:bg-white/10" aria-hidden="true" />
        <QuotaTrae trae={trae} accounts={accounts} />
        <div className="h-px bg-black/[0.08] dark:bg-white/10" aria-hidden="true" />
        <QuotaCopilot copilot={copilot} />
      </div>
    </GlassCard>
  );
}

function QuotaGrok({ grok }) {
  const remaining = typeof grok?.remaining === 'number' ? Math.max(0, Math.min(100, grok.remaining)) : null;
  const pace = formatQuotaPace(grok?.pace);
  return (
    <div>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="size-1.5 shrink-0 rounded-full bg-neutral-400 dark:bg-white/45" aria-hidden="true" />
        <span className="text-[13px] font-semibold">Grok</span>
        <span className="text-[10px] text-neutral-400 dark:text-white/35">周额度</span>
      </div>
      <QuotaMeter percent={remaining} paceAt={grok?.paceAt} />
      <div className="mt-1.5 flex items-center gap-1.5 text-[10px] text-neutral-500 dark:text-white/45">
        <span className="text-[13px] font-semibold tabular-nums text-neutral-900 dark:text-white">
          {remaining === null ? '—' : formatQuotaPercent(remaining)}
        </span>
        <span aria-hidden className="text-neutral-400 dark:text-white/30">·</span>
        <span className="whitespace-nowrap">
          配速 <span className={paceClass(grok?.pace)}>{pace}</span>
        </span>
      </div>
    </div>
  );
}

function QuotaTrae({ trae, accounts }) {
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="size-1.5 shrink-0 rounded-full bg-teal-500/80" aria-hidden="true" />
          <span className="text-[13px] font-semibold">Trae CN</span>
          <span className="text-[10px] text-neutral-400 dark:text-white/35">积分</span>
        </div>
        <span className="text-[10px] whitespace-nowrap text-neutral-400 dark:text-white/35">可用 / 全部</span>
      </div>
      <div className="mt-1 space-y-0.5">
        <QuotaRow label="合计" pair={trae?.total} strong />
        {accounts.map((account, index) => (
          <QuotaRow key={account?.name || `account-${index}`} label={account?.name || `账号 ${index + 1}`} pair={account} />
        ))}
      </div>
    </div>
  );
}

function QuotaCopilot({ copilot }) {
  const remaining = typeof copilot?.available === 'number' && typeof copilot?.limit === 'number' && copilot.limit > 0
    ? Math.max(0, Math.min(100, (copilot.available / copilot.limit) * 100))
    : null;
  const pace = formatQuotaPace(copilot?.pace);
  return (
    <div>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="size-1.5 shrink-0 rounded-full bg-sky-500/80" aria-hidden="true" />
        <span className="text-[13px] font-semibold">Copilot</span>
      </div>
      <QuotaMeter percent={remaining} paceAt={copilot?.paceAt} />
      <div className="mt-1.5 flex items-center gap-1.5 text-[10px] text-neutral-500 dark:text-white/45">
        <span className="text-[13px] font-semibold tabular-nums text-neutral-900 dark:text-white">
          {formatQuotaNumber(copilot?.used)} / {formatQuotaNumber(copilot?.limit)}
        </span>
        <span aria-hidden className="text-neutral-400 dark:text-white/30">·</span>
        <span className="whitespace-nowrap">
          配速 <span className={paceClass(copilot?.pace)}>{pace}</span>
        </span>
      </div>
    </div>
  );
}

// 余额条：填充表示剩余，竖线是「按平均速度到现在应剩多少」的配速线。
function QuotaMeter({ percent, paceAt }) {
  const fill = typeof percent === 'number' && Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null;
  const mark = typeof paceAt === 'number' && Number.isFinite(paceAt) ? Math.max(0, Math.min(100, paceAt)) : null;
  return (
    <div className="relative mt-2 h-2.5">
      <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-black/10 dark:bg-white/15">
        <div className="h-full rounded-full bg-neutral-900/80 dark:bg-white/85" style={{ width: `${fill ?? 0}%` }} />
      </div>
      {mark !== null && (
        <span
          aria-hidden
          className="absolute top-0 h-full w-0.5 -translate-x-1/2 rounded-full bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.35)] dark:bg-neutral-900 dark:shadow-[0_0_0_1px_rgba(255,255,255,0.55)]"
          style={{ left: `${mark}%` }}
        />
      )}
    </div>
  );
}

function QuotaRow({ label, pair, strong = false }) {
  const available = formatQuotaNumber(pair?.available);
  const used = formatQuotaNumber(pair?.used);
  const limit = formatQuotaNumber(pair?.limit);
  return (
    <div className="flex items-baseline justify-between gap-2 text-[12px] leading-[1.35]">
      <span className={`min-w-0 truncate ${strong ? 'font-medium text-neutral-800 dark:text-white/85' : 'text-neutral-600 dark:text-white/65'}`}>
        {label}
      </span>
      <span className="shrink-0 whitespace-nowrap tabular-nums">
        <span className={strong ? 'font-medium text-neutral-900 dark:text-white' : 'text-neutral-800 dark:text-white/85'}>{available}</span>
        <span className="mx-1 text-neutral-400 dark:text-white/30">/</span>
        <span className="text-neutral-500 dark:text-white/45">{limit}</span>
      </span>
    </div>
  );
}

function paceClass(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.round(value) === 0) {
    return 'font-medium text-neutral-700 dark:text-white/70';
  }
  // 配速按「剩余」口径：正数比平均多剩，负数花得比平均快。
  return value < 0
    ? 'font-medium text-amber-700 dark:text-amber-300/90'
    : 'font-medium text-emerald-700 dark:text-emerald-300/90';
}

function formatQuotaPercent(value) {
  return `${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(value)}%`;
}

function formatQuotaPace(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const points = Math.round(value);
  if (points > 0) return `+${points}%`;
  if (points < 0) return `−${Math.abs(points)}%`;
  return '±0%';
}

function formatQuotaNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(value);
}

function LiveRoutes({ routes, context, fallback }) {
  const [picked, setPicked] = useState(null);
  const last = routes.length === 0;
  const route = last ? fallback : routes.find((item) => item.id === picked) || routes[0];
  if (!route) return null;
  const selectedId = last ? fallback.id : route.id;
  return (
    <RouteCard
      route={route}
      context={last ? null : context.get(route.id)}
      last={last}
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
  const meta = [
    route.fallback ? '回退' : '',
    `耗时 ${elapsed || '—s'}`,
    `首字 ${firstToken || '—s'}`,
  ].filter(Boolean);
  return (
    <GlassCard
      blur={1}
      className="flex-1 rounded-[28px] p-4"
      role="group"
      aria-label={route.account || route.model || route.id}
    >
      {tabs ? <div className="mb-3">{tabs}</div> : null}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="-mt-[5px] text-2xl font-semibold tracking-tight">{formatModel(route.model)}</p>
          </div>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-sm text-neutral-600 dark:text-white/75">
            <span>{route.account || '还没落到账号'}</span>
            <span aria-hidden className="text-neutral-400 dark:text-white/35">·</span>
            <span className="text-neutral-500 dark:text-white/55">
              {[formatModel(route.provider), formatModel(route.agent)].filter((item) => item !== '—').join(' · ') || '—'}
            </span>
          </p>
        </div>
        {last ? (
          <GlassBadge still className="h-[25px]! w-14! shrink-0 bg-neutral-600!" speed={0}>
            {formatClock(route.time)}
          </GlassBadge>
        ) : (
          <GlassBadge className="w-14! shrink-0 bg-emerald-500!" dotColor="#ffffff" speed={0.22} hoverBoost={false}>
            实时
          </GlassBadge>
        )}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <Phase phase={route.phase} routeId={route.id} replay={!last} />
        <p className="ml-auto min-w-0 text-right text-sm leading-5 text-neutral-600 dark:text-white/65">
          {meta.map((item, index) => (
            <span key={item} className="inline-block whitespace-nowrap">
              {index > 0 ? <span aria-hidden className="mx-1 text-neutral-400 dark:text-white/35">·</span> : null}
              {item}
            </span>
          ))}
        </p>
      </div>
      <div className="mt-3">
        <div className="mb-1 flex justify-between text-sm text-neutral-600 dark:text-white/70">
          <span>上下文窗口</span>
          <span className="tabular-nums">
            {shown
              ? `${formatContext(shown.tokens)} / ${formatContext(shown.window)}${percent ? ` · ${percent}` : ''}`
              : '—'}
          </span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-black/10 dark:bg-white/15">
          <div className="h-full rounded-full bg-neutral-900 dark:bg-white" style={{ width: `${width}%` }} />
        </div>
        <PromptParts parts={shown?.parts} />
      </div>
    </GlassCard>
  );
}

const PROMPT_KINDS = {
  system: { label: '系统提示词', color: '#8b5cf6' },
  tools: { label: '工具', color: '#14b8a6' },
  skills: { label: '技能', color: '#94a3b8' },
  files: { label: '文件', color: '#84cc16' },
  results: { label: '工具结果', color: '#d97706' },
  chat: { label: '会话内容', color: '#3b82f6' },
  upstream: { label: '上游缓存', color: '#9ca3af' },
};

function PromptParts({ parts }) {
  const items = useMemo(() => {
    const totals = new Map();
    for (const part of parts || []) {
      if (!part || !PROMPT_KINDS[part.kind]) continue;
      // Magpie 把 AGENTS.md 之类的项目文件单列为 memory，展示时并入「文件」。
      const kind = part.kind === 'memory' ? 'files' : part.kind;
      totals.set(kind, (totals.get(kind) || 0) + Math.max(0, Number(part.tokens) || 0));
    }
    const list = [...totals].filter(([, tokens]) => tokens > 0);
    const sum = list.reduce((total, [, tokens]) => total + tokens, 0);
    return sum > 0 ? list.map(([kind, tokens]) => ({ ...PROMPT_KINDS[kind], kind, tokens, share: tokens / sum })) : [];
  }, [parts]);
  // 图例固定两行（6 格），没有数据时用空槽占位，卡片高度不会随数据出现而跳动。
  const slots = Array.from({ length: Math.max(6, items.length) }, (_, index) => items[index] || null);
  return (
    <div className="mt-1.5" aria-label="提示词构成">
      <p className="text-sm text-neutral-600 dark:text-white/70">提示词构成</p>
      <div className="mt-1 flex h-2 overflow-hidden rounded-full bg-black/10 dark:bg-white/15" aria-hidden="true">
        {items.map((item) => (
          <span key={item.kind} style={{ flexGrow: item.tokens, flexBasis: 0, backgroundColor: item.color }} />
        ))}
      </div>
      <div className="mt-1 grid auto-rows-[16.5px] grid-cols-3 gap-x-2 gap-y-1 text-[11px] text-neutral-500 dark:text-white/55">
        {slots.map((item, index) => (
          <span
            key={item?.kind || `empty-${index}`}
            className="flex items-center gap-1 whitespace-nowrap tabular-nums"
          >
            {item ? (
              <>
                <span className="size-2 rounded-sm" style={{ backgroundColor: item.color }} aria-hidden="true" />
                {item.label} {formatShare(item.share)}
              </>
            ) : null}
          </span>
        ))}
      </div>
    </div>
  );
}

function formatShare(value) {
  const percent = value * 100;
  return `${percent >= 10 || percent === 0 ? Math.round(percent) : Math.round(percent * 10) / 10}%`;
}

// 阶段按顺序播放：状态跳得再快，也先走完中间每一步，透镜动画不会被打断。
function usePhaseSequence(target, routeId, replay) {
  const normalized = normalizePhase(target) || 'started';
  const settled = !replay && isSettled(normalized);
  const [shown, setShown] = useState(() => (settled ? normalized : 'started'));
  const shownRef = useRef(shown);
  const queue = useRef([]);
  const timer = useRef(0);
  const routeRef = useRef(null);

  useEffect(() => {
    // 新请求一律从「开始」起播，哪怕第一次拿到的阶段已经靠后。
    const isNewRoute = routeRef.current !== routeId;
    if (isNewRoute) {
      routeRef.current = routeId;
      clearTimeout(timer.current);
      timer.current = 0;
      // 回看最近一条已完成的路由时直接显示终态，不重播整段动画。
      const begin = !replay && isSettled(normalized) ? normalized : 'started';
      shownRef.current = begin;
      setShown(begin);
      queue.current = phasePath(begin, normalized);
    } else {
      const current = shownRef.current;
      if (normalized === current) {
        queue.current = [];
        return;
      }
      const path = phasePath(current, normalized);
      queue.current = path.length ? path : [normalized];
    }
    if (timer.current) return;
    const step = (delay) => {
      timer.current = setTimeout(() => {
        const next = queue.current.shift();
        if (next === undefined) {
          timer.current = 0;
          return;
        }
        shownRef.current = next;
        setShown(next);
        step(PHASE_STEP_MIN);
      }, delay);
    };
    step(isNewRoute && queue.current.length ? PHASE_STEP_MIN : 0);
  }, [normalized, routeId, replay]);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = 0;
    },
    [],
  );

  return shown;
}

function Phase({ phase, routeId, replay = true }) {
  const shown = usePhaseSequence(phase, routeId, replay);
  const steps = FLOW.some(([id]) => id === shown)
    ? FLOW
    : [...FLOW, [shown, PHASE_LABELS[shown] || shown]];
  const current = steps.findIndex(([id]) => id === shown);
  return (
    <div
      data-glass-host=""
      role="tablist"
      aria-label="阶段"
      className="pointer-events-none relative isolate inline-flex max-w-full shrink-0 flex-wrap items-center gap-1 rounded-full bg-black/[0.05] p-1 select-none dark:bg-white/[0.08]"
    >
      <GlassLens value={shown || null} />
      {steps.map(([id, label], index) => {
        const selected = id === shown;
        const passed = current >= 0 && index < current;
        return (
          <span
            key={id}
            role="tab"
            aria-selected={selected}
            className={`relative inline-flex h-6 shrink-0 items-center justify-center rounded-full px-2.5 text-sm whitespace-nowrap transition-colors duration-200 ${
              selected
                ? 'font-medium text-neutral-900 dark:text-white [[data-glass-traveling]_&]:text-neutral-500 dark:[[data-glass-traveling]_&]:text-neutral-400'
                : passed
                  ? 'text-neutral-500 dark:text-white/55'
                  : 'text-neutral-400 dark:text-white/35'
            }`}
          >
            {selected && (
              <span
                aria-hidden
                data-glass-highlight=""
                className="absolute inset-0 rounded-full bg-white [[data-glass-moving]_&]:opacity-0 dark:bg-neutral-700"
              />
            )}
            <span className="relative z-20">{label}</span>
          </span>
        );
      })}
    </div>
  );
}

function PeriodTabs({ value, onChange }) {
  return (
    <div
      data-glass-host=""
      role="tablist"
      aria-label="用量周期"
      className="relative isolate inline-flex max-w-full flex-wrap items-center gap-1 rounded-full bg-black/[0.05] p-1 dark:bg-white/[0.08]"
    >
      <GlassLens value={value} />
      {PERIODS.map(([id, label]) => {
        const selected = id === value;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(id)}
            className={`relative inline-flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-full px-2.5 text-xs font-semibold whitespace-nowrap transition-colors duration-200 outline-none select-none focus-visible:ring-2 focus-visible:ring-[#3291FF] ${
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
            <span className="relative z-20">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

// 「今天」按小时；其它周期按天，标签是 Magpie 给的 `Dec 11` 这类文本。
function UsageBars({ points, period }) {
  const hourly = period === 'today';
  const rows = (points || []).map((point) => ({
    label: point?.label || '',
    value: pointTotal(point),
  }));
  if (rows.length < 2) return null;
  const max = Math.max(...rows.map((row) => row.value), 1);
  const chart = 55;
  const title = hourly ? '今天按小时的用量柱状图' : '按天的用量柱状图';
  // 按天时只标首、中、尾，避免标签挤在一起。
  const dayLabels = new Set([0, Math.floor((rows.length - 1) / 2), rows.length - 1]);
  return (
    <div className="mt-2">
      <div className="flex items-end gap-[3px]" style={{ height: chart + 16 }} role="img" aria-label={title}>
        {rows.map((row, index) => {
          const share = row.value / max;
          const height = row.value > 0 ? Math.max(3, Math.round(share * chart)) : 2;
          const showLabel = hourly
            ? index % 3 === 0 && Number.isFinite(Number(row.label))
            : dayLabels.has(index);
          return (
            <div key={row.label + '-' + index} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1 self-stretch">
              <div
                className="w-full rounded-[2px] bg-neutral-900/75 dark:bg-white/75"
                style={{ height, opacity: row.value > 0 ? 1 : 0.2 }}
                title={(hourly ? row.label + ' 时' : row.label) + ' · ' + formatTokens(row.value)}
              />
              <span className="h-3 text-[9px] leading-none whitespace-nowrap text-neutral-400 dark:text-white/40">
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
  // Magpie 的 HitRate：CacheRead 除以不含 cache_unknown 的提示词总量；没有可用分母时为 null。
  const prompt = input + cacheRead + cacheWrite - cacheUnknown;
  return {
    // 与 Magpie 的 tokensOf + cacheOf 一致：cache_unknown 是 input/cache 的子集，不能再加一次。
    total: input + output + cacheRead + cacheWrite,
    input,
    output,
    cacheRead,
    cacheWrite,
    cacheUnknown,
    hitRate: prompt > 0 ? cacheRead / prompt : null,
    reasoning: numberOf(summary?.reasoning),
    calls: numberOf(summary?.calls),
    cost: numberOf(summary?.cost),
    series: summary?.series || [],
  };
}

function pointTotal(point) {
  return numberOf(point?.input) + numberOf(point?.output) + numberOf(point?.cache_read) + numberOf(point?.cache_write);
}

function numberOf(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

// 个别名字有固定写法，不能按单词首字母大写规则处理。
const MODEL_NAMES = new Map([
  ['trae-cn', 'Trae CN'],
  ['trae cn', 'Trae CN'],
]);

function formatModel(value) {
  if (typeof value !== 'string' || !value.trim()) return '—';
  const text = value.trim();
  const fixed = MODEL_NAMES.get(text.toLowerCase());
  if (fixed) return fixed;
  const words = text
    .replace(/-/g, ' ')
    .replace(/(^|[\s/])([a-z])/g, (_, lead, letter) => lead + letter.toUpperCase());
  // Flash 和 Max 同时出现时，Max 是冗余后缀。
  const parts = words.split(' ');
  if (parts.some((part) => part === 'Flash') && parts.some((part) => part === 'Max')) {
    return parts.filter((part) => part !== 'Max').join(' ');
  }
  return words;
}

function formatTokens(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs < 10000) return new Intl.NumberFormat('zh-CN').format(Math.round(value));
  // 万不带小数；亿按整数位数决定小数位：1 位 2 位小数，2 位 1 位，3 位不带小数。
  const wan = Math.round(value / 10000);
  if (Math.abs(wan) < 10000) {
    return new Intl.NumberFormat('zh-CN').format(wan) + '万';
  }
  const yi = value / 100000000;
  let digits = 2;
  // 四舍五入可能进位（如 9.999 → 10.00、99.99 → 100），按进位后的位数重新定小数位。
  for (let step = 0; step < 3; step += 1) {
    const rounded = Number(yi.toFixed(digits));
    const integerDigits = Math.floor(Math.abs(rounded)).toString().length;
    const allowed = integerDigits >= 3 ? 0 : integerDigits === 2 ? 1 : 2;
    if (allowed === digits) break;
    digits = allowed;
  }
  return new Intl.NumberFormat('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(yi) + '亿';
}

// 「万」比数字轻一些，不跟大数字抢视线。
function TokenText({ value, unitClassName = 'font-medium' }) {
  const text = formatTokens(value);
  const unit = text.endsWith('亿') ? '亿' : text.endsWith('万') ? '万' : '';
  if (!unit) return text;
  return (
    <>
      {text.slice(0, -1)}
      <span className={unitClassName}>{unit}</span>
    </>
  );
}

// 与 Magpie 的 HitPct 一致：整百分数，四舍五入会误报 100% 或 0% 时保留 1–2 位小数。
function formatHitRate(rate) {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '—';
  let text = '';
  let shown = 0;
  for (let digits = 0; digits <= 2; digits += 1) {
    text = (rate * 100).toFixed(digits);
    shown = Number(text);
    if (rate <= 0 || rate >= 1 || (shown > 0 && shown < 100)) break;
  }
  if (rate < 1 && shown >= 100) text = '99.99';
  if (rate > 0 && shown <= 0) text = '0.01';
  return `${text}%`;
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

// 路由卡右上角只显示时:分，不带日期和秒。
function formatClock(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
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
