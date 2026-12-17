# Atoms

Atoms 是一个在浏览器里运行的 AI 应用生成工作台：用一句话生成单文件网页应用，在 Preview 里点选元素直接修改，一键发布到公开链接，并自动获得托管的 D1 数据后端。

> 实现基线：`docs/技术方案/`（00–13，含 P0 修订 R1–R7）。`docs/技术方案.md` 是 v1.1 历史参考。

## 能力

- **纯前端 Agent**：`@atoms/agent-loop` 在浏览器内运行；用户自填 API URL / Key / Model，浏览器直连 OpenAI 兼容、Responses 或 Anthropic 端点（无服务端模型代理）。
- **单文件产物**：内联 HTML/CSS/JS，≤ 48KB；模型修改优先 `<atoms-patch>` 定点替换，整文件重写兜底；自动修复重试 1 次。
- **Preview 沙箱**：`iframe sandbox`（不含 `allow-same-origin`）+ CSP `connect-src 'none'`；桥脚本提供 `window.atoms.db`、Design 事件与 Console 捕获。
- **Design 点选即改**：L1 确定性补丁（文案 / 样式 / token，0 token）+ L2 定向 AI patch；`⌘Z` 撤销、300ms 合并版本。
- **atoms.db 三端一致**：预览 IndexedDB / 发布 D1 / 导出 localStorage 共用同一套 engine 语义（校验、查询、唯一、`$inc`）。
- **发布与更新**：`/s/:slug` 公开页、ETag / 304、CSP、`max-age=60, must-revalidate`；`Publish` → `Update` 语义；Update 不动线上数据（除非显式 reset）。
- **鉴权**：`X-Atoms-Publish-Key`（发布许可）+ `X-Atoms-Owner-Token`（首次 PUT 返回的 ownerToken）；seed 用 `X-Seed-Token`。
- **Connectors**：模型连接器 + 浏览器直连 Streamable HTTP MCP（`atoms-mcp-demo` 提供 3 个只读工具）。
- **4 个模板 + 3 个 Discover 种子**：0 token 创建项目。

## 快速开始

要求 Node ≥ 22、pnpm 10.26.0。为避免 wrangler 最新版要求 Node ≥ 22.19，仓库固定 `wrangler@4.172.1`（可在 Node 22.16 运行；如需升级 wrangler 请同步升级 Node）。

```sh
pnpm install
pnpm dev          # studio :5173 / publish :8787 / mcp-demo :8788
```

本地发布服务需要 `.dev.vars`（不入库，参考 `workers/publish/.dev.vars.example`）：

```sh
cd workers/publish
npx wrangler d1 migrations apply atoms-db --local
cp .dev.vars.example .dev.vars   # 填 PUBLISH_KEY / ADMIN_TOKEN / STUDIO_ORIGIN
```

浏览器打开 `http://localhost:5173` → Connectors 填模型 → Home 描述想法 → 生成 → Preview 点选编辑 → Publish。
本地 `STUDIO_ORIGIN` 需要与浏览器打开的 Origin 一致（默认 `http://localhost:5173`）。

### 验证

```sh
pnpm check:architecture
pnpm check        # 架构 → 构建 → 类型 → 全量测试
pnpm test         # 仅测试
pnpm exec playwright install chromium   # 首次安装 E2E 浏览器
pnpm test:e2e     # Playwright E2E：模型自动获取 + 生成主链路
node scripts/deploy.mjs --dry-run
```

`pnpm check` 当前的模块测试：design-patch / app-runtime / agent / bridge / connectors / publish Worker / mcp-demo / templates lint / UI 交互。

## 部署（Cloudflare）

```sh
cd workers/publish && npx wrangler d1 create atoms-db     # 把返回的 database_id 填入 wrangler.jsonc
npx wrangler secret put PUBLISH_KEY
npx wrangler secret put ADMIN_TOKEN
# 设置 STUDIO_ORIGIN，然后：
pnpm deploy
VITE_PUBLISH_URL=https://atoms-publish.<sub>.workers.dev VITE_MCP_DEMO_URL=https://atoms-mcp-demo.<sub>.workers.dev/mcp pnpm --filter @atoms/studio build
# 或按 docs/技术方案/02 §7 的顺序执行
PUBLISH_URL=https://atoms-publish.<sub>.workers.dev ADMIN_TOKEN=... pnpm seed
```

- 3 个 Worker：`atoms-studio`（静态 SPA）、`atoms-publish`（Hono + D1 + Rate Limiting binding）、`atoms-mcp-demo`（无状态 JSON-RPC）。
- 需要 D1 与 secrets；`wrangler.jsonc` 的 `database_id` 是账号资源标识，可以提交。
- Studio 构建期变量：`VITE_PUBLISH_URL`、`VITE_MCP_DEMO_URL`（本地默认 `http://localhost:8787` / `http://localhost:8788/mcp`）。

## 安全与真实边界（请诚实阅读）

- **API Key 只在本机 IndexedDB（`settings.model`）**；不会进入 messages / versions / appData / 发布 HTML / 导出文件 / 项目导出 JSON / 日志。
- **发布页与数据 API 公开可读可写、无登录鉴权**（设计前提）。只有集合白名单、字段/体积/条数上限、唯一约束、原子条件 `$inc` 与限流；**不要存放敏感数据**。`PUBLISH_KEY` 只阻止路人滥用发布能力，`ownerToken` 只证明对某个 slug 的所有权，不是用户账号体系。
- 预览沙箱无 `allow-same-origin`，预览代码无法读 Studio 的 IndexedDB / Key / DOM；但 Studio 页面本身不设 CSP（需连接任意用户 LLM 端点）。
- 导出 HTML 的 `atoms.db` 存在浏览器 `localStorage`；跨设备共享必须用 Publish 链接。
- 所有限额：HTML ≤ 48KB（发布打包后 ≤ 64KB）、单条记录 ≤ 4KB、每集合默认 500 条、集合数 ≤ 8、字段数 ≤ 32、嵌套深度 ≤ 3、where ≤ 5 键、请求体 ≤ 16KB、初始数据 ≤ 300KB。
- D1 免费额度：每天 5M 行读 / 100K 行写；`where` 下推与 `COUNT(*)` 已实现，业务字段排序不下推 SQL（内存 `applyQuery` 对拍一致）。公开写接口仍可能被刷；限流优先用 Rate Limiting binding，缺失时降级 Cache API 固定窗口（测试环境最后降级内存计数）。
- 时间统一 ISO 8601；云端时间由服务端生成。

## 已知限制（按基线搁置，不做「顺手修」）

- L1 样式用 `!important`，会覆盖 `:hover` 等交互态（R9）；每次 L1 变更重挂 srcdoc，会丢表单输入/滚动位置（R8）。
- 生成 48KB 应用可能数分钟，无进度字节提示（R11）；无 prompt caching（R12）。
- 业务字段排序用 `localeCompare`，跨环境可能不同；混合类型无全序（R13）；云端业务排序走内存路径规避。
- 本地原子性只在同一浏览器 profile 内（R14）；没有跨设备本地事务。
- 发布前检查的静态扫描是正则，可能误报（R15），且为硬阻断。
- Update 无存量 unique 冲突预检（R16）；自动补的 `el-<hash4>` fid 跨版本会漂移（R17）。
- 无结构化日志/用量监控（R18）；无 OpenAI 官方端点（需支持 CORS 的端点）、无代理层（R10）。
- 语音输入、参考图、Stripe/GitHub/Supabase 真实集成仅为占位/P1。

## Roadmap

多文件工程与构建沙箱、Edge Functions、登录与权限、文件存储、实时订阅、自定义域名、GitHub 同步、支付集成等（详见 `docs/技术方案/00-方案评审.md` §4）。

## 仓库结构

```
apps/studio/        React 工作台（routes / features / agent / bridge / store / lib）
packages/agent-loop vendored 通用 Agent SDK（不写产品逻辑）
packages/app-runtime atoms.db engine + 三端 shim + compose*Html + protocol
packages/design-patch parse5 + css-tree 纯函数（fid / L1 / patch / 校验 / meta）
packages/connector-spec Connector 契约
workers/publish     Hono + D1 发布与云数据后端
workers/mcp-demo    演示 MCP Server
seeds/              4 模板 + 3 Discover 种子
scripts/            deploy / seed / 架构检查
docs/技术方案/       模块规格 00–13
```
