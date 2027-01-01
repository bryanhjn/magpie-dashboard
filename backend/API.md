# Magpie 监看接口

伴生程序只读 Magpie，再把脱敏后的数据给远程前端。前端只访问这里列出的接口，不访问 Magpie。

生产环境跑在极空间 Docker 里，和 Magpie 共用网络命名空间。部署片段见 `compose.fragment.yml`。本机可以用正在运行的 Magpie 做验证：`npm test` 是假数据，`npm run verify` 会连 `MAGPIE_URL`（默认 `http://127.0.0.1:3425`）。

## 环境变量

| 变量 | 默认 | 作用 |
|---|---|---|
| `WATCH_TOKEN` | 无，必须设置 | 访问令牌。没设置时进程直接退出 |
| `WATCH_ADDR` | `0.0.0.0:3480` | 监听地址。容器里必须是 `0.0.0.0`，不能只听 `127.0.0.1` |
| `MAGPIE_URL` | `http://127.0.0.1:3425` | Magpie 网关。生产环境保持回环地址 |
| `WATCH_ALLOW_ORIGIN` | `*` | CORS 的 `Access-Control-Allow-Origin` |
| `WATCH_FX_RATE` | 无 | 固定的人民币兑美元汇率。设了就不联网取 |
| `WATCH_FX_URL` | 无 | 取汇率的地址，默认 `https://open.er-api.com/v6/latest/USD` |

令牌放在下面任一请求头，不要放进 URL：

- `Authorization: Bearer <WATCH_TOKEN>`
- `X-Watch-Token: <WATCH_TOKEN>`

除 `GET /healthz` 和 CORS 预检 `OPTIONS` 外，缺少或错误的令牌返回 `401`：

```json
{"error":"unauthorized"}
```

## 数据怎么来

| 对外数据 | Magpie 来源 | 刷新 |
|---|---|---|
| 在途路由 | `GET /v1/magpie/route-events/snapshot`，再 SSE `GET /v1/magpie/route-events?after=<cursor>` | 长连接。断线、`409` 或 `event: reset` 时重新快照 |
| 并发计数 | `GET /v1/magpie/concurrency` | 约 1 秒 |
| 进行中的上下文 | `GET /v1/magpie/trace` | 约 1 秒。只留 token、窗口和比例 |
| 账号额度 | `GET /v1/magpie/quotas` | 约 60 秒。只留 Grok、Trae CN、OpenCode Go 和 Copilot |
| 新完成的请求 | `GET /v1/magpie/usage/requests?cursor=now`，之后用返回的 `next_cursor` | 约 2 秒 |
| 今天 / 7 天 / 30 天 | `GET /v1/magpie/usage/requests?period=`（账本合计与 series，含其他电脑同步来的调用） | 约 15 秒 |
| 全部用量 | 同上，`period=all` | 约 60 秒 |
| 模型窗口 | `GET /v1/models` 的 `context_window` | 约 60 秒 |

请求流水从进程启动之后的新完成请求开始，不回放整本用量账。历史总量来自账本的 `?period=` 页（`limit=1`，只取合计与 series），不是 `/v1/magpie/usage` 概览：概览只含本机，账本还包含其他电脑同步来的调用。游标过期或 Magpie 重启导致对不上时，重新从“现在”开始，并在一次更新里带上 `gap: true`，不会把整本账读进内存。

路由 `id` 和用量行里的 `route_id` 都是 Magpie 路由整数的 base36，和 Magpie 路由事件里的 `id` 相同。上下文和在途路由用这个 id 对齐。

上下文优先用 trace 里已经算好的 `prompt.tokens` 和 `prompt.window`。窗口缺失或为 0 时，用该模型的 `context_window`。比例是 `tokens / window`，可以大于 1。

## 接口

`GET /healthz` 不需要令牌。

```json
{"ok":true}
```

`GET /api/snapshot` 是当前全部公开状态。`GET /api/events` 是 SSE：连上先发 `event: snapshot`，之后按变化推送。空闲时约 15 秒一个 `event: heartbeat`，数据是 `{}`。断线后重新连接即可，会再收到完整快照。

其余接口是快照里的一块：

| 方法 | 路径 | 内容 |
|---|---|---|
| GET | `/api/routes` | 在途路由 |
| GET | `/api/context` | 进行中的上下文占用 |
| GET | `/api/concurrency` | 并发计数 |
| GET | `/api/models` | `{ "models": [ ... ] }` |
| GET | `/api/quotas` | Grok、Trae CN、OpenCode Go、Copilot 的额度摘要 |
| GET | `/api/usage` | 今天、`7d`、`30d`、`all` 汇总 |
| GET | `/api/usage/requests` | 最近最多 200 条新完成请求 |

## 字段

路由项只含：`id`、`time`、`agent`、`provider`、`model`、`attempt`、`fallback`、`phase`、`status`、`failed`、`ms`、`ttft_ms`，以及有当前尝试时的 `account`。`account` 是 trace 里这次尝试的显示名，可以是邮箱。没有尝试、或显示名像密钥、路径时不带这个字段。

`GET /api/routes` 的形状是 `{ active, items, recent }`。`recent` 是最近结束的几条路由，新的在前，最多 8 条，用来在没有在途请求时仍显示上一次。

`phase` 为 `started`、`attempt`、`responding`、`attempt_done`、`done`、`dropped`。`done` 和 `dropped` 会作为最后一条路由事件推送，然后从在途列表去掉。SSE 的 `route` 事件：

```json
{"route":{"id":"10","phase":"done","agent":"demo","status":200},"removed":true,"active":0}
```

上下文项：`id`、`model`、`tokens`、`window`、`ratio`、`parts`。没有进行中的请求时是空数组。`parts` 是提示词构成的 token 明细，只含 `kind` 和 `tokens`，不带提示词正文、文件名或路径。`kind` 为 `system`、`tools`、`skills`、`memory`、`files`、`results`、`chat`、`upstream` 之一，未知分类直接丢掉：

```json
{"kind":"system","tokens":6706}
```

额度项的形状：

```json
{
  "updated": "2026-12-11T16:30:28.954Z",
  "grok": { "remaining": 67, "used": 33, "pace": 16.2, "resetsAt": "2026-12-17T12:20:13.076Z" },
  "trae": {
    "total": { "available": 2388.15, "used": 3711.85, "limit": 6100 },
    "rows": [{ "name": "初霜二八", "available": 1419.78, "used": 1980.22, "limit": 3400 }]
  },
  "opencodeGo": {
    "rows": [
      { "key": "5h", "used": 0, "remaining": 100 },
      { "key": "7d", "used": 9, "remaining": 91, "pace": 5.3, "paceAt": 85.7, "resetsAt": "2026-12-28T00:00:00.000Z" },
      { "key": "month", "used": 51, "remaining": 49, "pace": 39, "paceAt": 10, "resetsAt": "2027-01-03T05:59:11.000Z" }
    ]
  },
  "copilot": { "available": 5156.7, "used": 843.3, "limit": 6000, "resetsAt": "2027-01-01T00:00:00.000Z" }
}
```

`grok.pace` / `opencodeGo.rows[].pace` / `copilot.pace` 按「剩余」口径给出：窗口时间已走过的百分比减去已用百分比。正数表示比平均多剩，负数表示花得比平均快（与 Magpie `QuotaWindow.Pace` 符号相反）。`paceAt` 是平均进度线在剩余条上的位置（100 − 已过时间占比）；OpenCode Go 与 Grok 一样按剩余条显示，前端把 `remaining` 作为进度条填充和百分比，配速线直接用 `paceAt`。Copilot 的窗口名不带长度，按月窗口（上个月同日到重置时刻）计算；OpenCode Go 的 `month` 同理，`7d` 是 7 天窗口，`5h` 是 5 小时滚动窗口（空闲时没有 `resetsAt`，也就没有 `pace` / `paceAt`）。Trae CN 的 `available` / `used` 是积分，分母用 `limit`；Copilot 的 `available` / `used` 是 Premium 请求数，分母用 `limit`；OpenCode Go 的 `used` / `remaining` 是 0–100 的百分比。Trae CN 的账号名来自显示名，邮箱和错误原文不外传。没有数据时对应字段是 `null`。

并发只含三个数字：`requests`、`waiting`、`tools`。

模型项：`id`、`context_window`、`max_input_tokens`、`max_output_tokens`。

汇率项：`cny_per_usd`、`source`（`live`、`config` 或 `fallback`）、`fetched_at`。每天取一次，取不到时先用 7.2 兜底。Magpie 的 `cost` 是美元，前端用它换成人民币。

汇总的键是 `today`、`7d`、`30d`、`all`。每个周期含 `period`、`since`、调用和 token 合计，以及 `series`、`agents`、`models`、`providers`。合计数字只来自这些字段：`calls`、`errors`、`canceled`、`retried`、`input`、`output`、`cache_read`、`cache_write`、`cache_unknown`、`reasoning`、`cost`、`timed`、`ttft_ms`。模型只保留 `provider` 和 `model`，不保留可能带主机名的复合 id。

请求行：`id`、`seq`、`origin`、`time`、`agent`、`provider`、`model`、`requested`、`served`、`input`、`output`、`cache_read`、`cache_write`、`reasoning`、`ms`、`ttft_ms`、`status`、`failed`、`cost`、`effort`、`kind`、`stop`、`route_id`。`failed` 表示状态码大于等于 400 且不是取消（状态 499 或 Magpie 标了取消）。`GET /api/usage/requests` 的形状：

```json
{"rows":[],"deleted":[],"gap":false,"live":true}
```

`live` 为 true 表示已经跟上 Magpie 的增量游标。`rows` 新的在前。SSE 的 `usage` 事件只带这次新行、删除的 id，或某一段刚刷新的汇总，不重复整个快照。

`status` 里每个来源是 `starting`、`ok`，或短码：`unreachable`、`unauthorized`、`snapshot_required`、`cursor_expired`、`cursor_reset`、`cursor_invalid`、`cursor_filter_changed`、`busy`、`upstream`。没有 Magpie 的错误原文。

## 不会出现的内容

对外 JSON 不包含提示词、密钥、目录、主机、会话 id、调用方 key、原始请求 id，或 Magpie 的错误文本。用量汇总和请求流水也不包含账号。在途路由上的 `account` 只是当前尝试的显示名。响应是按字段挑出来重新组装的，不会把 Magpie 的 JSON 原样转出去。Magpie 的游标也只留在进程内。

## 本地验证

在 `backend/` 目录：

```bash
npm test
WATCH_TOKEN=verify-token npm run verify
```

`npm run verify` 会临时拉起服务，对照本机 Magpie 检查每个接口的状态、汇总数字、模型窗口、并发和脱敏，然后退出。
