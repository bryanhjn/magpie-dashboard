import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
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

// 纯色深灰底上没有多少可折射的内容。给卡片加强边缘：折射更深、饱和度略高、
// 带一点色散，并补一条很淡的内描边，让圆角处能看出玻璃的厚度。
const CARD_OPTICS = {
  refraction: 2.6,
  bendDepth: 0.85,
  bendCurve: 6,
  saturation: 1.9,
  dispersion: 0.12,
  borderColor: '#ffffff',
  borderAlpha: 0.09,
  borderWidth: 1,
  outlineColor: '#000000',
  outlineAlpha: 0.22,
  fresnel: 1.25,
  rim: 1.2,
};

// 周期 tab 条铺满卡片内容宽度、四个按钮等分：左右间距就永远等于卡片的左右内边距（16px），
// 和上间距一致，也不会因为 1px 舍入把「全部」挤到第二行。
// 卡片 13rem 时每个 tab 约 38.5px，文字最宽的「30天」25.3px，`px-1.5` 刚好放得下。
const PERIOD_TAB = 'relative inline-flex h-6 min-w-0 flex-1 cursor-pointer items-center justify-center rounded-full px-1.5 text-xs font-semibold whitespace-nowrap transition-colors duration-200 outline-none select-none focus-visible:ring-2 focus-visible:ring-[#3291FF]';

// 卡内滚动时表头固定在顶部，用实色盖住下面滚过的行。
// 行距用单元格内边距做（见下方 td 的 `py-1`），不用 `border-spacing`：后者会把表头
// 推到表格顶端下方 4px，吸顶到 `top-0` 时会突然上移 4px。
// 表头多留 `pb-2` 的实色底，滚过的行文字顶端不会从下缘露出来。
const STICKY_HEAD = 'sticky top-0 z-10 bg-neutral-100 pb-2 font-medium dark:bg-[#202020]';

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

  useEffect(() => {
    if (!sameOrigin && (!baseUrl || !token)) return undefined;
    let stopped = false;
    let controller;
    async function connect() {
      while (!stopped) {
        controller = new AbortController();
        try {
          setLink('connecting');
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
  const net = netState(link, problems);
  const lastRoute = (state?.routes?.recent || [])[0] || null;
  // 只显示一张卡：优先最新的实时请求，没有在途请求时保留最近一条已完成。
  const activeRoute = routes[0] || lastRoute;
  const liveCount = routes.length;

  return (
    <div className="app-shell relative min-h-screen text-neutral-900 dark:text-white min-[900px]:h-dvh min-[900px]:min-h-0 min-[900px]:overflow-hidden">
      {/* 不设最大宽度：最外圈留白是 `p-1.5`（6px），为卡片之间 `gap-3`（12px）的一半。
          之前 `max-w-6xl` 在 1920 宽下两侧各留 384px，和卡片间距对不上。 */}
      <main className="relative z-10 flex w-full flex-col gap-3 p-1.5 min-[900px]:h-full min-[900px]:min-h-0">
        {/* 第一行固定 250px：这是实时请求带数据（上下文 + 提示词构成）时路由卡的自然高度，
            空状态或数据未到齐时也不缩，避免整行跳动。右栏 13rem（208px）沿用同一列宽。 */}
        <div className="grid grid-cols-1 gap-3 min-[900px]:h-[250px] min-[900px]:grid-rows-[minmax(0,1fr)] min-[900px]:grid-cols-[minmax(0,1fr)_13rem]">
          <section className="grid grid-cols-1 gap-3 min-[900px]:h-full min-[900px]:min-h-0 min-[900px]:grid-rows-[minmax(0,1fr)] min-[900px]:grid-cols-[minmax(0,1fr)_13rem]" aria-label="在途路由">
            <div className="flex min-w-0 flex-col gap-3 min-[900px]:h-full min-[900px]:min-h-0">
              {activeRoute ? (
                <RouteCard
                  route={activeRoute}
                  context={liveCount > 0 ? context.get(activeRoute.id) : null}
                  done={liveCount === 0}
                  liveCount={liveCount}
                  net={net}
                />
              ) : (
                <GlassCard blur={1} optics={CARD_OPTICS} className="flex flex-1 flex-col rounded-[28px] p-4">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-lg">现在没有在途请求</p>
                    {net && <StatusBadge net={net} />}
                  </div>
                </GlassCard>
              )}
            </div>
            <QuotaCard quotas={state?.quotas} />
          </section>

          <GlassCard blur={1} optics={CARD_OPTICS} className="h-full min-w-0 rounded-[28px] px-4 pt-4 pb-3" role="group" aria-label="今天的 token">
            <div className="flex justify-center">
              <PeriodTabs value={period} onChange={setPeriod} />
            </div>
            <div className="mt-2 flex items-end justify-between gap-2">
              <p className="min-w-0 shrink text-4xl font-semibold tracking-tight whitespace-nowrap tabular-nums"><RollingTokenText value={summary.total} /></p>
              <span className="shrink-0 translate-y-[2px] text-lg whitespace-nowrap tabular-nums text-neutral-500 dark:text-white/70">
                <RollingText text={formatCost(summary.cost, fxRate)} />
              </span>
            </div>
            <dl className="mt-3 grid grid-cols-3 gap-x-2 text-sm">
              <Stat label="输入" value={summary.input} />
              <Stat label="输出" value={summary.output} />
              <Stat label="命中率" text={formatHitRate(summary.hitRate)} />
            </dl>
            <div className="mt-3">
              <UsageBars points={summary.series} period={period} />
            </div>
          </GlassCard>
        </div>

        <GlassCard blur={1} optics={CARD_OPTICS} className="flex min-w-0 flex-col rounded-[28px] p-4 min-[900px]:min-h-0 min-[900px]:flex-1">
          <h2 className="text-sm font-semibold text-neutral-800 dark:text-white/85">近期调用</h2>
          <div className="scroll-hidden mt-2 min-h-0 min-[900px]:flex-1 overflow-auto">
              {recent.length === 0 ? (
                <p className="text-sm text-neutral-500 dark:text-white/60">这次启动之后还没有新完成的调用</p>
              ) : (
                <table className="w-full min-w-[40rem] text-left text-sm">
                  <thead className="text-neutral-500 dark:text-white/50">
                    <tr>
                      <th className={STICKY_HEAD}>时间</th>
                      <th className={STICKY_HEAD}>模型</th>
                      <th className={STICKY_HEAD}>输入</th>
                      <th className={STICKY_HEAD}>输出</th>
                      <th className={STICKY_HEAD}>缓存</th>
                      <th className={STICKY_HEAD}>耗时</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map((row) => (
                      <tr key={row.id} className="text-neutral-800 dark:text-white/85">
                        <td className="py-1 pr-4 whitespace-nowrap">{formatTime(row.time)}</td>
                        <td className="py-1 pr-4">
                          <span className={row.failed ? 'text-rose-700 dark:text-rose-200' : ''}>{formatModel(row.model || row.served)}</span>
                          <span className="ml-2 text-neutral-400 dark:text-white/45">{formatModel(row.provider)}</span>
                        </td>
                        <td className="py-1 pr-4 tabular-nums"><TokenText value={row.input} unitClassName="font-normal" /></td>
                        <td className="py-1 pr-4 tabular-nums"><TokenText value={row.output} unitClassName="font-normal" /></td>
                        <td className="py-1 pr-4 tabular-nums"><TokenText value={(row.cache_read || 0) + (row.cache_write || 0)} unitClassName="font-normal" /></td>
                        <td className="py-1 whitespace-nowrap">{formatMs(row.ms) || '—'}</td>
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

// 背景固定为纯色 rgb(18, 19, 20)，只用深色主题：浅色主题的深色文字压在这个底色上会看不清。
// 顶栏已经去掉；以后要加切换按钮时，先确认新背景能同时容纳两套文字颜色。
export function useTheme() {
  useEffect(() => {
    document.documentElement.classList.add('dark');
  }, []);
  return ['dark', () => {}];
}

function Stat({ label, value, text }) {
  return (
    <div className="text-center">
      <dt className="text-[11px] leading-5 text-neutral-500 dark:text-white/55">{label}</dt>
      <dd className="mt-0.5 text-[16px] leading-5 whitespace-nowrap tabular-nums">
        {text === undefined ? <RollingTokenText value={value} unitClassName="font-normal" /> : <RollingText text={text} />}
      </dd>
    </div>
  );
}

// Trae CN 暂时隐藏：组件、后端 trae 字段都保留，以后改回 true 即可恢复，与 OpenCode Go 二选一。
const SHOW_TRAE = false;

// 路由卡右侧的账号额度：Grok / OpenCode Go / Copilot，组间细线分隔。
function QuotaCard({ quotas }) {
  const grok = quotas?.grok || null;
  const trae = quotas?.trae || null;
  const opencodeGo = quotas?.opencodeGo || null;
  const copilot = quotas?.copilot || null;
  // 固定两行：两个 Trae CN 账号，缺一个也用占位行补齐，卡片高度不跳。
  const accounts = [0, 1].map((index) => trae?.rows?.[index] || null);
  return (
    <GlassCard
      blur={1}
      optics={CARD_OPTICS}
      className="hidden h-full min-w-0 flex-col rounded-[28px] p-4 min-[900px]:flex"
      role="group"
      aria-label="账号额度"
    >
      <div className="flex flex-1 flex-col justify-between gap-0">
        <QuotaGrok grok={grok} />
        <div className="-mx-1 h-[1.5px] bg-black/[0.14] dark:bg-white/[0.18]" aria-hidden="true" />
        {SHOW_TRAE ? (
          <QuotaTrae trae={trae} accounts={accounts} />
        ) : (
          <QuotaOpenCodeGo opencodeGo={opencodeGo} />
        )}
        <div className="-mx-1 h-[1.5px] bg-black/[0.14] dark:bg-white/[0.18]" aria-hidden="true" />
        <QuotaCopilot copilot={copilot} />
      </div>
    </GlassCard>
  );
}

// 供应商图标来自 Magpie 的 gui/assets/icons（lobehub/icons）。Grok、Trae、OpenCode 是单色，
// 用 currentColor 跟随主题；Copilot 是彩色渐变，原样保留。
function ProviderIcon({ provider }) {
  const className = 'size-3.5 shrink-0';
  if (provider === 'grok') {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">
        <path d="M6.469 8.776L16.512 23h-4.464L2.005 8.776H6.47zm-.004 7.9l2.233 3.164L6.467 23H2l4.465-6.324zM22 2.582V23h-3.659V7.764L22 2.582zM22 1l-9.952 14.095-2.233-3.163L17.533 1H22z" />
      </svg>
    );
  }
  if (provider === 'trae') {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">
        <path d="M24 20.541H3.428v-3.426H0V3.4h24V20.54zM3.428 17.115h17.144V6.827H3.428v10.288zm8.573-5.196l-2.425 2.424-2.424-2.424 2.424-2.424 2.425 2.424zm6.857-.001l-2.424 2.423-2.425-2.423 2.425-2.425 2.424 2.425z" />
      </svg>
    );
  }
  if (provider === 'opencode') {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">
        <path d="M16 6H8v12h8V6zm4 16H4V2h16v20z" />
      </svg>
    );
  }
  if (provider === 'copilot') {
    return (
      // GitHub Copilot 的单色标志，和 Grok / Trae 一样跟随主题。
      <svg className={className} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">
        <path d="M19.245 5.364c1.322 1.36 1.877 3.216 2.11 5.817.622 0 1.2.135 1.592.654l.73.964c.21.278.323.61.323.955v2.62c0 .339-.173.669-.453.868C20.239 19.602 16.157 21.5 12 21.5c-4.6 0-9.205-2.583-11.547-4.258-.28-.2-.452-.53-.453-.868v-2.62c0-.345.113-.679.321-.956l.73-.963c.392-.517.974-.654 1.593-.654l.029-.297c.25-2.446.81-4.213 2.082-5.52 2.461-2.54 5.71-2.851 7.146-2.864h.198c1.436.013 4.685.323 7.146 2.864zm-7.244 4.328c-.284 0-.613.016-.962.05-.123.447-.305.85-.57 1.108-1.05 1.023-2.316 1.18-2.994 1.18-.638 0-1.306-.13-1.851-.464-.516.165-1.012.403-1.044.996a65.882 65.882 0 00-.063 2.884l-.002.48c-.002.563-.005 1.126-.013 1.69.002.326.204.63.51.765 2.482 1.102 4.83 1.657 6.99 1.657 2.156 0 4.504-.555 6.985-1.657a.854.854 0 00.51-.766c.03-1.682.006-3.372-.076-5.053-.031-.596-.528-.83-1.046-.996-.546.333-1.212.464-1.85.464-.677 0-1.942-.157-2.993-1.18-.266-.258-.447-.661-.57-1.108-.32-.032-.64-.049-.96-.05zm-2.525 4.013c.539 0 .976.426.976.95v1.753c0 .525-.437.95-.976.95a.964.964 0 01-.976-.95v-1.752c0-.525.437-.951.976-.951zm5 0c.539 0 .976.426.976.95v1.753c0 .525-.437.95-.976.95a.964.964 0 01-.976-.95v-1.752c0-.525.437-.951.976-.951zM7.635 5.087c-1.05.102-1.935.438-2.385.906-.975 1.037-.765 3.668-.21 4.224.405.394 1.17.657 1.995.657h.09c.649-.013 1.785-.176 2.73-1.11.435-.41.705-1.433.675-2.47-.03-.834-.27-1.52-.63-1.813-.39-.336-1.275-.482-2.265-.394zm6.465.394c-.36.292-.6.98-.63 1.813-.03 1.037.24 2.06.675 2.47.968.957 2.136 1.104 2.776 1.11h.044c.825 0 1.59-.263 1.995-.657.555-.556.765-3.187-.21-4.224-.45-.468-1.335-.804-2.385-.906-.99-.088-1.875.058-2.265.394zM12 7.615c-.24 0-.525.015-.84.044.03.16.045.336.06.526l-.001.159a2.94 2.94 0 01-.014.25c.225-.022.425-.027.612-.028h.366c.187 0 .387.006.612.028-.015-.146-.015-.277-.015-.409.015-.19.03-.365.06-.526a9.29 9.29 0 00-.84-.044z" />
      </svg>
    );
  }
  return null;
}

function QuotaGroupHeader({ provider, name, tag, right }) {
  return (
    // 名称、标签、右侧口径共用 12.5px 行高再垂直居中：盒子中心一致，中英文混排也不会错位。
    <div className="flex items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="text-neutral-700 dark:text-white/75"><ProviderIcon provider={provider} /></span>
        <span className="text-[14px] leading-[15px] font-semibold tracking-tight">{name}</span>
        {tag ? <span className="translate-y-px text-[9.5px] leading-[15px] text-neutral-400 dark:text-white/35">{tag}</span> : null}
      </div>
      {right ? (
        <span className="shrink-0 text-[9.5px] leading-[15px] whitespace-nowrap text-neutral-400 dark:text-white/35">{right}</span>
      ) : null}
    </div>
  );
}

function QuotaPace({ value }) {
  return (
    <span className="inline-flex translate-y-[0.5px] items-center gap-1 rounded-full bg-black/[0.04] px-1.5 py-[2px] text-[9.5px] leading-none text-neutral-500 dark:bg-white/[0.07] dark:text-white/45">
      配速 <span className={paceClass(value)}>{formatQuotaPace(value)}</span>
    </span>
  );
}

function QuotaGrok({ grok }) {
  const remaining = typeof grok?.remaining === 'number' ? Math.max(0, Math.min(100, grok.remaining)) : null;
  return (
    <div>
      <QuotaGroupHeader provider="grok" name="Grok" tag="周额度" />
      <QuotaMeter percent={remaining} paceAt={grok?.paceAt} className="mt-1.5" />
      <div className="mt-0.5 flex items-center justify-between gap-2">
        <span className="text-[13px] leading-none font-semibold tabular-nums text-neutral-900 dark:text-white">
          {remaining === null ? '—' : formatQuotaPercent(remaining)}
        </span>
        <QuotaPace value={grok?.pace} />
      </div>
    </div>
  );
}

function QuotaTrae({ trae, accounts }) {
  return (
    <div>
      <QuotaGroupHeader provider="trae" name="Trae CN" tag="积分" right="可用 / 全部" />
      <div className="mt-1 space-y-[3px]">
        <QuotaRow label="合计" pair={trae?.total} strong />
        {accounts.map((account, index) => (
          <QuotaRow key={account?.name || `account-${index}`} label={account?.name || `账号 ${index + 1}`} pair={account} />
        ))}
      </div>
    </div>
  );
}

// OpenCode Go 是套餐限额：5 小时、7 天、月度三个窗口。与 Grok 一样显示剩余可用值：
// 进度条填充剩余比例，竖线是「按平均速度到现在应剩多少」的位置；百分比取剩余值，四舍五入为整数。
const GO_WINDOWS = [
  ['5h', '5h'],
  ['7d', '7天'],
  ['month', '月度'],
];

function QuotaOpenCodeGo({ opencodeGo }) {
  const rows = GO_WINDOWS.map(([key, label]) => {
    const row = opencodeGo?.rows?.find((item) => item.key === key) || null;
    const raw = typeof row?.remaining === 'number' && Number.isFinite(row.remaining)
      ? row.remaining
      : typeof row?.used === 'number' && Number.isFinite(row.used) ? 100 - row.used : null;
    const remaining = raw === null ? null : Math.max(0, Math.min(100, raw));
    // 后端 paceAt 就是平均线在剩余条上的位置（100 - 已过时间占比），直接传给余额条。
    const paceAt = typeof row?.paceAt === 'number' && Number.isFinite(row.paceAt) ? row.paceAt : null;
    return { key, label, remaining, paceAt };
  });
  return (
    <div>
      <QuotaGroupHeader provider="opencode" name="OpenCode Go" />
      {/* 三行共用一个网格：1fr 的进度条列完全等宽，首尾对齐；百分比数字固定在 2ch 宽度内。 */}
      <div className="mt-1.5 grid grid-cols-[1.75rem_minmax(0,1fr)_2rem] items-center gap-x-1.5 gap-y-1.5">
        {rows.map(({ key, label, remaining, paceAt }) => (
          <Fragment key={key}>
            <span className="text-[11px] leading-none text-neutral-500 dark:text-white/50">{label}</span>
            <QuotaMeter percent={remaining} paceAt={paceAt} />
            <span className="flex items-baseline justify-end text-[11px] leading-none font-medium whitespace-nowrap tabular-nums text-neutral-700 dark:text-white/70">
              {remaining === null ? (
                <span className="inline-block w-[2ch] text-right">—</span>
              ) : (
                <>
                  <span className="inline-block w-[2ch] text-right">{Math.round(remaining)}</span>
                  <span className="text-neutral-400 dark:text-white/40">%</span>
                </>
              )}
            </span>
          </Fragment>
        ))}
      </div>
    </div>
  );
}

function QuotaCopilot({ copilot }) {
  const remaining = typeof copilot?.available === 'number' && typeof copilot?.limit === 'number' && copilot.limit > 0
    ? Math.max(0, Math.min(100, (copilot.available / copilot.limit) * 100))
    : null;
  return (
    <div>
      <QuotaGroupHeader provider="copilot" name="Copilot" tag="月额度" />
      <QuotaMeter percent={remaining} paceAt={copilot?.paceAt} className="mt-1.5" />
      <div className="mt-0.5 flex items-center justify-between gap-2">
        <span className="text-[13px] leading-none font-semibold tabular-nums text-neutral-900 dark:text-white">
          {formatQuotaNumber(copilot?.used)}
          <span className="mx-1 font-normal text-neutral-400 dark:text-white/30">/</span>
          <span className="font-medium text-neutral-600 dark:text-white/60">{formatQuotaNumber(copilot?.limit)}</span>
        </span>
        <QuotaPace value={copilot?.pace} />
      </div>
    </div>
  );
}

// 余额条：填充表示剩余，竖线是「按平均速度到现在应剩多少」的配速线。
function QuotaMeter({ percent, paceAt, className = '' }) {
  const fill = typeof percent === 'number' && Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null;
  const mark = typeof paceAt === 'number' && Number.isFinite(paceAt) ? Math.max(0, Math.min(100, paceAt)) : null;
  // 填充低于配速线（花得更快、余量不足）偏橙；填充高于配速线（余量充足，进度在配速线右侧）偏绿。
  // 越远叠色越重；正好压在线上时保留原来的白色。
  const gap = fill !== null && mark !== null ? fill - mark : 0;
  const tint = Math.abs(gap) < 0.5 ? null : Math.min(0.8, 0.05 + Math.abs(gap) * 0.035);
  const tintColor = gap < 0
    ? { light: '#b45309', dark: '#fbbf24' }
    : { light: '#047857', dark: '#34d399' };
  return (
    <div className={`relative h-2.5 ${className}`}>
      <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-black/10 dark:bg-white/15">
        <div className="relative h-full rounded-full bg-neutral-900/80 dark:bg-white/85" style={{ width: `${fill ?? 0}%` }}>
          {tint !== null && (
            <>
              <span
                aria-hidden
                className="absolute inset-0 rounded-full bg-[var(--tint)] dark:hidden"
                style={{ '--tint': tintColor.light, opacity: tint }}
              />
              <span
                aria-hidden
                className="absolute inset-0 hidden rounded-full bg-[var(--tint)] dark:block"
                style={{ '--tint': tintColor.dark, opacity: tint }}
              />
            </>
          )}
        </div>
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
  const limit = formatQuotaNumber(pair?.limit);
  return (
    <div className={`flex items-baseline justify-between gap-2 ${strong ? 'text-[12.5px]' : 'text-[11px]'}`}>
      <span className={`min-w-0 truncate ${strong ? 'font-medium text-neutral-800 dark:text-white/85' : 'text-neutral-500 dark:text-white/50'}`}>
        {label}
      </span>
      <span className="shrink-0 whitespace-nowrap tabular-nums">
        <span className={strong ? 'font-semibold text-neutral-900 dark:text-white' : 'text-neutral-700 dark:text-white/70'}>{available}</span>
        <span className="mx-1 text-neutral-300 dark:text-white/25">/</span>
        <span className={strong ? 'text-neutral-500 dark:text-white/45' : 'text-neutral-400 dark:text-white/35'}>{limit}</span>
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

// 「×」在同字号下墨迹比中文低约 1.5px，单独上移。
const BADGE_LIFT = { '×': -1 };

function RouteCard({ route, context, done = false, liveCount = 0, net = null }) {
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
      optics={CARD_OPTICS}
      className="flex-1 rounded-[28px] p-4 min-[900px]:flex min-[900px]:min-h-0 min-[900px]:flex-col"
      role="group"
      aria-label={route.account || route.model || route.id}
    >
      {/* 900px 及以上卡片高度固定为 250px；提示词有第 7 类（上游缓存）或换行时在卡片内滚动，避免撑高第一行。
          滚动层放在内容区里，不要把 overflow-hidden 加在 GlassCard 上：玻璃 canvas 会外扩到卡片之外。 */}
      <div className="scroll-hidden min-[900px]:min-h-0 min-[900px]:flex-1 min-[900px]:overflow-y-auto">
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
          {net ? (
            <StatusBadge net={net} />
          ) : done ? (
            <GlassBadge still className="h-[25px]! w-14! shrink-0 bg-neutral-600!" speed={0}>
              {formatClock(route.time)}
            </GlassBadge>
          ) : (
            // 「实时 ×N」比「实时」长，固定 56px 会切掉后半段。单条时保持 56px，多条时按内容加宽。
            <GlassBadge
              className={`${liveCount > 1 ? 'w-[76px]!' : 'w-14!'} shrink-0 bg-emerald-500!`}
              dotColor="#ffffff"
              speed={0.22}
              hoverBoost={false}
              charLift={BADGE_LIFT}
            >
              {liveCount > 1 ? `实时 ×${liveCount}` : '实时'}
            </GlassBadge>
          )}
        </div>
        <div className="mt-3 flex items-center justify-between gap-2">
          <Phase phase={route.phase} routeId={route.id} replay={!done} />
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
      </div>
    </GlassCard>
  );
}

// 网络状态复用路由卡右上角的槽位：正常时不显示，只有正在连接、断线、配置缺失或上游异常时出现。
// 宽度固定为状态徽标的两倍，文案压到 2–4 个字，避免把标题挤走。
const NET_TONE = {
  warn: 'bg-amber-500!',
  bad: 'bg-red-500!',
};

function StatusBadge({ net }) {
  return (
    <GlassBadge
      still
      className={`h-[25px]! w-28! shrink-0 ${NET_TONE[net.tone]}`}
      speed={0}
    >
      {net.label}
    </GlassBadge>
  );
}

const PROMPT_KINDS = {
  system: { label: '系统提示词', color: '#9f84dc' },
  tools: { label: '工具', color: '#39aca0' },
  skills: { label: '技能', color: '#a3acb8' },
  files: { label: '文件', color: '#8abb3e' },
  results: { label: '工具结果', color: '#c38032' },
  chat: { label: '会话内容', color: '#6b94d6' },
  upstream: { label: '上游缓存', color: '#a8acb3' },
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
      className="relative isolate flex w-full items-center gap-1 rounded-full bg-black/[0.05] p-1 dark:bg-white/[0.08]"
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
            className={`${PERIOD_TAB} ${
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
      <div className="flex items-end gap-[3px] px-1" style={{ height: chart + 16 }} role="img" aria-label={title}>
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
              <span
                className={`h-3 text-[9px] leading-none whitespace-nowrap text-neutral-400 dark:text-white/40 ${
                  index === 0 ? 'translate-x-[3px]' : index === rows.length - 1 ? '-translate-x-[3px]' : ''
                }`}
              >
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

// 「万」「亿」缩到数字的 0.9 倍：中文字形占满 em 框，同字号会显得比数字还大。
// 不做任何上下偏移，跟数字共用同一行、按自然基线对齐。
function TokenText({ value, unitClassName = 'font-medium' }) {
  const text = formatTokens(value);
  const unit = text.endsWith('亿') ? '亿' : text.endsWith('万') ? '万' : '';
  if (!unit) return text;
  return (
    <>
      {text.slice(0, -1)}
      <span className={`text-[0.9em] ${unitClassName}`}>{unit}</span>
    </>
  );
}

// 逐位滚轮：每位数字是一条 0–9 的竖条，换值时按最短方向滚到新数字。
// 效果同 liquid glass 文档里的 NumberFlow；这里不引入依赖，自己实现。
const ROLL_STEPS = Array.from({ length: 30 }, (_, index) => String(index % 10));
const ROLL_DURATION = 560;

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return reduced;
}

function RollingDigit({ digit, reduced, animateOnMount = false }) {
  const startPos = animateOnMount && !reduced ? 10 + digit - 1 : 10 + digit;
  const [pos, setPos] = useState(startPos);
  const [moving, setMoving] = useState(false);
  const posRef = useRef(startPos);
  const firstRun = useRef(true);
  const setPosition = (next, isMoving) => {
    posRef.current = next;
    setPos(next);
    setMoving(isMoving);
  };
  // 新位数入场：先停在前一位，下一帧再滚到目标；不依赖 StrictMode 的重复 effect。
  useEffect(() => {
    if (!animateOnMount || reduced) return undefined;
    const frame = requestAnimationFrame(() => setPosition(10 + digit, true));
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    if (reduced) {
      setPosition(digit, false);
      return;
    }
    const current = ((posRef.current % 10) + 10) % 10;
    let delta = (digit - current + 10) % 10;
    if (delta > 5) delta -= 10;
    if (posRef.current > 24 || posRef.current < 6) {
      // 先无过渡地回到中段（视觉位置不变），下一帧再按最短方向滚过去。
      const base = 10 + current;
      setPosition(base, false);
      const frame = requestAnimationFrame(() => setPosition(base + delta, true));
      return () => cancelAnimationFrame(frame);
    }
    setPosition(posRef.current + delta, true);
  }, [digit, reduced]);
  // 滚完归一化到 0–9：视觉位置不变，下一次滚动的距离仍然最短。
  const settle = () => {
    if (!moving) return;
    setPosition(10 + (((posRef.current % 10) + 10) % 10), false);
  };
  return (
    <span aria-hidden="true" className="inline-block h-[1em] w-[1ch] overflow-hidden align-baseline">
      <span
        className="flex flex-col"
        style={{
          transform: `translateY(${-pos}em)`,
          transition: moving ? `transform ${ROLL_DURATION}ms cubic-bezier(0.22, 0.61, 0.36, 1)` : 'none',
        }}
        onTransitionEnd={settle}
      >
        {ROLL_STEPS.map((value, index) => (
          <span key={index} className="flex h-[1em] shrink-0 items-center justify-center leading-none">{value}</span>
        ))}
      </span>
    </span>
  );
}

// 按「位」编号：整数部分从右往左（个位永远是 `i1`），小数部分从左往右（十分位是 `d0`）。
// 不能简单按「从右往左第几个字符」编号：`163` 与 `11.4` 的字符数不同，小数点会让对齐整体错位，
// 结果是该滚的位被当成同一个实例复用、跳过动画，而不该滚的位反而重新挂载。
function RollingText({ text }) {
  const reduced = usePrefersReducedMotion();
  // 首次渲染整组不动画；之后位数变化新增的数字从上方滚入。
  const seen = useRef(false);
  useEffect(() => {
    seen.current = true;
  }, []);
  const [integer, fraction = null] = text.includes('.') ? text.split('.') : [text, null];
  const cells = [...integer].map((char, index) => ({ key: `i${integer.length - index}`, char }));
  if (fraction !== null) {
    cells.push({ key: 'dot', char: '.' });
    [...fraction].forEach((char, index) => cells.push({ key: `d${index}`, char }));
  }
  return (
    <span className="inline-flex items-baseline tabular-nums">
      <span className="sr-only">{text}</span>
      {cells.map(({ key, char }) =>
        /\d/.test(char)
          ? <RollingDigit key={key} digit={Number(char)} reduced={reduced} animateOnMount={seen.current} />
          : <span key={key} aria-hidden="true">{char}</span>,
      )}
    </span>
  );
}

function RollingTokenText({ value, unitClassName = 'font-medium' }) {
  const text = formatTokens(value);
  const unit = text.endsWith('亿') ? '亿' : text.endsWith('万') ? '万' : '';
  return (
    <>
      <RollingText text={unit ? text.slice(0, -1) : text} />
      {unit ? <span className={`text-[0.9em] ${unitClassName}`}>{unit}</span> : null}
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
  const converted = typeof rate === 'number' && Number.isFinite(rate) && rate > 0;
  const amount = converted ? value * rate : value;
  // 金额随位数收减小数：百位 1 位、千位及以上 0 位；百位以下仍保留 2 位，避免小额被抹平。
  const abs = Math.abs(amount);
  const digits = abs >= 1000 ? 0 : abs >= 100 ? 1 : 2;
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: converted ? 'CNY' : 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(amount);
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

// 只把「需要用户注意」的状态转成徽标文案。`starting` 是启动阶段的正常状态，
// 断线重试、鉴权失败、用量缺口这类才值得占用卡片右上角。
function netState(link, problems) {
  if (link === 'missing') return { tone: 'bad', label: '缺配置' };
  if (link === 'connecting') return { tone: 'warn', label: '连接中' };
  if (link !== 'open') return { tone: 'bad', label: '已断线' };
  const gap = problems.some((item) => item.includes('缺口'));
  if (gap) return { tone: 'warn', label: '用量缺口' };
  if (problems.length > 0) return { tone: 'bad', label: '数据异常' };
  return null;
}

function problemList(status, link) {
  const items = [];
  if (link === 'missing') items.push('缺少配置');
  else if (link !== 'open') items.push(link === 'connecting' ? '正在连接' : '连接中断');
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
