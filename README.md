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

需要 Node.js 20 或更高版本，以及一个正在运行的 Magpie（默认 `http://127.0.0.1:3425`）。

### 一键启动

双击仓库根目录的 `start-dev.cmd`。脚本会：

1. 检查 Node.js，缺少依赖时自动 `npm install`。
2. 从 `frontend/public/config.js` 的 `local.token` 读出 `WATCH_TOKEN`；没有这个文件时从 `config.example.js` 复制一份并提示填写。
3. 启动伴生程序（`3480`）和 Vite 开发服务器（`5173`），两者都就绪后打开 `http://127.0.0.1:5173`。

关闭脚本窗口会一并停止这次启动的两个进程。

### 手动启动

#### 1. 启动后端

```powershell
cd backend
$env:WATCH_TOKEN = "replace-with-a-long-random-token"
$env:MAGPIE_URL = "http://127.0.0.1:3425"
npm.cmd start
```

默认监听 `0.0.0.0:3480`。健康检查地址是 `http://127.0.0.1:3480/healthz`，该接口不需要令牌。

#### 2. 配置前端

另开一个终端，启动前端：

```powershell
cd frontend
npm.cmd install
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

#### 3. 启动前端

```powershell
npm.cmd run dev
```

浏览器打开 `http://127.0.0.1:5173`。

#### 4. 验证

```powershell
curl.exe http://127.0.0.1:3480/healthz
curl.exe -H "Authorization: Bearer <your-token>" http://127.0.0.1:3480/api/snapshot
```

`/healthz` 返回 `{"ok":true}`，快照接口返回 JSON。有在途请求时，卡片右上角显示「实时」，说明 SSE 已连上。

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

两个容器都只读、去掉全部 capabilities，并使用 `network_mode: "service:magpie"` 与 Magpie 共用网络命名空间。这样伴生程序访问 `127.0.0.1:3425` 才是 Magpie 自己的回环，Magpie 的 trace 接口也只对本机开放。

### 1. 准备镜像

仓库根目录的 `magpie-watch.tar` 和 `magpie-dashboard-web.tar` 是 `linux/amd64` 镜像，在部署机上导入：

```bash
docker load -i magpie-watch.tar
docker load -i magpie-dashboard-web.tar
```

导入后的标签是 `magpie-watch:local` 和 `magpie-dashboard-web:local`。也可以在 `backend/` 用 `docker build -t magpie-watch:local .` 自行构建伴生程序镜像。

### 2. 准备令牌

两个容器共用同一个 `WATCH_TOKEN`，放在 Magpie compose 同目录的 `.env` 里，不要写进 compose 文件：

```bash
WATCH_TOKEN=replace-with-a-long-random-token
```

用 `openssl rand -hex 32` 之类的方式生成。

### 3. 合并 compose 片段

把 `backend/compose.fragment.yml` 和 `frontend/compose.fragment.yml` 里的服务追加到现有 Magpie 的 `services:` 下。两者都不写 `ports` 和 `networks`。

然后在 `magpie` 服务的 `ports` 里追加网页端口：

```yaml
services:
  magpie:
    ports:
      - "3481:3481"   # 看板网页
```

只有需要让局域网或别的程序直接访问伴生接口时，才再加 `"3480:3480"`；网页容器在内部已经通过 `127.0.0.1:3480` 访问它，不需要对外暴露。

### 4. 启动

```bash
docker compose up -d
```

第一次部署必须带上 `magpie`：`3481` 的端口映射写在 magpie 服务上，只有重建 magpie 才会生效。这会短暂重启 Magpie 网关。

之后只更新这两个镜像时，可以只重建它们，不影响 Magpie：

```bash
docker compose up -d --force-recreate magpie-watch magpie-dashboard-web
```

两个片段都写了 `pull_policy: never`，compose 不会去 registry 拉它们。如果面板的「更新镜像」先对全部服务执行 `pull`，或者日志里出现 `pull access denied for magpie-watch`，就跳过面板，直接用上面的命令：

```bash
docker compose pull magpie
docker compose up -d magpie
docker compose up -d --force-recreate magpie-watch magpie-dashboard-web
```

只拉取 Magpie 自己的镜像，两个本地镜像只从已导入的 tar 里取。

### 在极空间面板更新 Magpie（不开 SSH）

较新的 compose 认 `pull_policy: never`，面板的「构建」只会拉取 `magpie`，两个本地镜像直接用已导入的。

部分极空间面板用的是旧版 compose，会忽略这个字段，日志里仍能看到 `magpie-watch Pulling` 和 `pull access denied`。这时看日志顺序：`magpie Pulled` 出现在报错之前，说明新镜像已经拉下来了，接着点「启动」即可，`up` 不会再去拉取，会用新镜像重建三个容器。

如果「启动」也不行，才退回手动流程：

1. 把两段伴生服务临时删掉或整段注释。
2. 点「构建」，只更新 `magpie`。
3. 把两段服务贴回去，点「启动」。

### 每天自动更新（可选）

`deploy/updater.fragment.yml` 提供一个 `magpie-updater` 容器，绕开面板，每天拉取一次 Magpie，镜像有变化时把三个容器一起重建。

它把 `/var/run/docker.sock` 挂进容器，再执行 `docker compose pull magpie` 和 `docker compose up -d`。项目名、工作目录和 compose 文件从 `magpie` 容器的 compose 标签里读，不需要在容器里重新写一份配置。

启用前改三处：

1. `deploy/updater.fragment.yml` 里 `magpie` compose 目录的宿主机路径，容器内必须用同一个路径挂载。
2. `run.sh` 的挂载路径，指向仓库里的 `deploy/updater/run.sh`。
3. 需要的话改 `UPDATE_AT`（默认 `04:30`，容器用 `TZ=UTC-8` 表示北京时间）。

如果 `magpie` 容器上没有 compose 标签（面板创建的项目有时没有），把片段里的 `COMPOSE_PROJECT` 和 `COMPOSE_FILES` 取消注释，填面板显示的项目名和 compose 文件在宿主机上的绝对路径。配置不对时容器不会反复重启，而是停在运行状态，把原因写在日志里。

```bash
docker compose logs -f magpie-updater
```

日志里能看到每次 pull、是否重建、以及失败原因。`UPDATE_ON_START=true` 会在容器启动时先跑一次。

不用等定时，也可以从面板的容器终端里手动触发一次：

```bash
docker exec magpie-updater /usr/local/bin/run.sh once
```

代价是这个容器等同于宿主机 root：能读 `docker.sock` 就能操作所有容器。只在自己完全信任的 NAS 上开，不要把它暴露到网络。`docker:cli` 镜像本身需要先 `docker pull docker:cli`，所以 NAS 要能访问 Docker Hub。

### 5. 验证

```bash
docker compose ps
curl -fsS http://127.0.0.1:3481/healthz
```

网页容器的 `/healthz` 返回 `ok`。浏览器打开 `http://<部署机地址>:3481` 能看到实时数据即可。页面走同源代理，`/api/*` 由网页容器转发到伴生程序，浏览器不会拿到 `WATCH_TOKEN`。在 PowerShell 里把 `curl` 换成 `curl.exe`。

### 更新前端

改了 `frontend/` 之后重新构建并打包：

```powershell
cd frontend
npm.cmd run build
```

再用 `backend/scripts/pack-image.mjs` 生成新的 `magpie-dashboard-web.tar`（把 `server.mjs` 和 `dist/` 放进暂存目录，`--cmd node --cmd server.mjs --port 3481`），导入后执行上面的 `--force-recreate`。

## 测试

```powershell
cd backend
npm.cmd test

cd ..\frontend
npm.cmd run build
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
