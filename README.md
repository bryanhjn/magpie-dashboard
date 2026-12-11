# Magpie Dashboard

Magpie Dashboard 是一个只读的 Magpie 监看仪表盘。它由两部分组成：

- `backend/`：运行在 Magpie 旁边的 Node.js 伴生程序，读取 Magpie 的路由、并发、上下文和用量数据，再做脱敏和聚合。
- `frontend/`：React 看板，只连接伴生程序，不直接访问 Magpie。

伴生程序适合和 Magpie 共用网络命名空间部署，这样它可以通过本机回环地址读取只允许本机访问的 trace 接口。

## 功能

- 实时显示在途路由、阶段、模型、账号显示名和上下文占用，以及提示词构成的分类占比。
- 显示今天含缓存的 token、输入、输出、缓存读写、调用次数和费用。
- 展示最近完成的调用。
- 通过 SSE 推送快照和增量事件，断线后自动重连。
- 对外响应按允许字段重建，不转发提示词、密钥、目录、会话或错误原文。

## 目录

```text
backend/      Node.js 伴生程序、测试、Dockerfile 和 compose 片段
frontend/     React + Vite + liquid-glass 看板
```

## 本地运行

双击仓库根目录的 `start-dev.cmd` 即可同时启动伴生程序和看板开发服务器：脚本从 `frontend/public/config.js` 的 `local.token` 读取 `WATCH_TOKEN`，等两个服务就绪后打开 `http://127.0.0.1:5173`。关闭窗口会一并停止它们。下面的命令是等价的手动步骤。

### 1. 启动后端

需要 Node.js 20 或更高版本。

```powershell
cd backend
$env:WATCH_TOKEN = "replace-with-a-long-random-token"
$env:MAGPIE_URL = "http://127.0.0.1:3425"
npm start
```

默认监听 `0.0.0.0:3480`。健康检查地址是 `http://127.0.0.1:3480/healthz`，该接口不需要令牌。

### 2. 配置前端

```powershell
cd frontend
npm install
Copy-Item public/config.example.js public/config.js
```

编辑 `frontend/public/config.js`，填入伴生程序地址和与 `WATCH_TOKEN` 相同的令牌。这个文件已被忽略，不会提交到仓库。

```js
window.WATCH_CONFIG = {
  baseUrl: "auto",
  local: { baseUrl: "http://127.0.0.1:3480", token: "your-token" },
  remote: { baseUrl: "https://watch.example.com", token: "your-token" },
};
```

当 `baseUrl` 为 `"auto"` 时，从 `127.0.0.1` 或 `localhost` 打开会使用 `local`，其他地址使用 `remote`。

### 3. 启动前端

```powershell
npm run dev
```

浏览器打开 `http://127.0.0.1:5173`。

## 配置

后端读取以下环境变量：

| 变量 | 必填 | 默认值 | 说明 |
|---|---|---|---|
| `WATCH_TOKEN` | 是 | 无 | 对外接口令牌。缺失时进程退出。 |
| `WATCH_ADDR` | 否 | `0.0.0.0:3480` | 监听地址。容器内不能只绑回环地址。 |
| `MAGPIE_URL` | 否 | `http://127.0.0.1:3425` | Magpie 网关地址。 |
| `WATCH_ALLOW_ORIGIN` | 否 | `*` | CORS 允许来源。 |
| `WATCH_FX_RATE` | 否 | 自动获取 | 固定的美元兑人民币汇率。 |
| `WATCH_FX_URL` | 否 | 内置汇率接口 | 自定义汇率接口。 |

完整接口说明见 `backend/API.md`。

## Docker

在 `backend/` 构建镜像：

```powershell
docker build -t magpie-watch:local .
```

将 `backend/compose.fragment.yml` 合并到现有 Magpie compose 中。伴生程序使用 `network_mode: "service:magpie"`，因此不要再为它声明 `ports` 或 `networks`；把 `3480` 的宿主机映射加到 Magpie 服务上。

`WATCH_TOKEN` 应由部署环境注入，不要写进 compose 文件或仓库。

### 网页镜像

网页也可以放进同一个 compose，对外只开一个端口：

```powershell
cd frontend
npm.cmd run build
```

打包和导入用仓库根目录的 `magpie-dashboard-web.tar`（标签 `magpie-dashboard-web:local`）。合并 `frontend/compose.fragment.yml`，同样使用 `network_mode: "service:magpie"`，把 `3481` 加到 Magpie 服务的 ports 里。

网页容器会托管页面并把 `/api/*` 代理到 `127.0.0.1:3480`，令牌由 `WATCH_TOKEN` 在服务端注入，浏览器拿不到。

## 测试

```powershell
cd backend
npm test

cd ..\frontend
npm run build
```

## 安全说明

- 除了 `GET /healthz` 和 CORS 预检，所有接口都要求 `Authorization: Bearer <token>` 或 `X-Watch-Token`。
- 令牌不要放进 URL、截图或提交记录。
- 对外数据不包含提示词、账号凭据、密钥、目录、会话 id、调用方 key、原始请求/响应 id、错误原文或 Magpie 游标。
- 伴生程序只读 Magpie，不修改 Magpie 配置。

## 许可

项目代码使用 MIT License。`frontend/src/components/liquid-glass/` 来自
[bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass)，
同样使用 MIT License，署名见 `THIRD_PARTY_NOTICES.md`。
