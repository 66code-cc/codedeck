# CodeDeck 上线部署手册（生产环境）

本手册涵盖 CodeDeck 上线的全部 3 个独立发布链路：**桌面端安装包（Win/macOS/Linux）**、**动态广场后端（生产已部署于 `https://api.66code.cc/api/v1/plaza/*`，亦支持一键迁移至 Cloudflare Workers `plaza.66code.cc`）**、以及 **`sub2api` 桌面 OAuth 最小补丁**。

---

## 1. 动态广场后端（双形态：已上线的生产容器 + 可选 Cloudflare Workers）

### 方式 A：生产容器（已上线于 `https://api.66code.cc/api/v1/plaza/*`）
`services/plaza-worker/docker/` 使用 Node 24 内置 `node:sqlite` + 持久化卷运行同一份 Hono 打包产物（内存占用 ~18 MiB），由 Caddy 挂载在 `https://api.66code.cc/api/v1/plaza/*`。

### 方式 B：迁移至 Cloudflare Workers + D1 + R2（独立边缘域名 `plaza.66code.cc`）

```bash
cd services/plaza-worker

# 1) 登录 Cloudflare（首次）
pnpm dlx wrangler login

# 2) 创建 D1 数据库与 R2 存储桶
pnpm dlx wrangler d1 create codedeck-plaza
pnpm dlx wrangler r2 bucket create codedeck-plaza-bundles

# 3) 将输出中的 database_id 填入 wrangler.jsonc -> d1_databases[0].database_id

# 4) 执行数据库建表与官方精选种子迁移
pnpm run db:migrate:remote

# 5) 部署 Worker（自带每 6 小时 Cron Trigger 与 Observability 追踪）
pnpm run deploy
```

然后在 Cloudflare Dashboard → Workers → `codedeck-plaza-worker` → Triggers → Custom Domains 绑定 **`plaza.66code.cc`**。

---

## 2. 发布 `sub2api` 桌面端 OAuth 最小补丁（启用桌面端 GitHub / Google 一键登录）

已落盘文件（位于 `projects/66code-v2/backend/`）：
- `internal/handler/auth_desktop_oauth.go`（严格白名单校验 `http://127.0.0.1:<1024..65535>/oauth/callback` 与 `codedeck://auth/callback`，签发 90 秒一次性 `desktop_code`，绝不在浏览器 URL 暴露 JWT）
- `internal/handler/auth_desktop_oauth_test.go`
- `internal/handler/auth_email_oauth.go`（3 处极小挂载点）
- `internal/server/routes/auth.go`（注册 `POST /api/v1/auth/oauth/desktop/exchange`）

按现有 `projects/66code-v2/ops/` 发布脚本重编并滚动重启 `sub2api` 容器即可生效；未上线该补丁前，桌面端**邮箱密码登录 + 2FA + BYOK 模式**已可 100% 正常使用。

---

## 3. 桌面端多端构建与开源发布（MIT）

### 本地 Windows 真机打包
> 注意：若项目路径含空格或中文，请将 `CARGO_TARGET_DIR` 指向纯 ASCII 路径（防 MSVC `cl.exe D8050`）。

```powershell
$env:CARGO_TARGET_DIR = "$env:LOCALAPPDATA\codedeck-cargo-target"
pnpm install
pnpm validate:adapters
pnpm --filter @codedeck/desktop tauri build
```

产物位于 `%LOCALAPPDATA%\codedeck-cargo-target\release\bundle\`（`.exe` NSIS 安装程序与 `.msi` 安装包）。

### GitHub 三端自动构建发版（Windows + macOS Universal + Linux）
1. 将本目录推送至 `https://github.com/66code-cc/codedeck`（MIT 开源）；
2. 如需自动部署广场，在 GitHub Secrets 中配置 `CLOUDFLARE_API_TOKEN`；
3. 打标签并推送即可触发 `.github/workflows/release.yml` 自动生成三端安装包的 Draft Release：

```bash
git tag v0.1.0
git push origin v0.1.0
```
