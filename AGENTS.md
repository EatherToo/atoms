# Atoms · Agent 工作指南

本文件适用于整个仓库。先检查工作区和相关模块，再修改；不要凭旧对话中的路径猜测当前实现。

## 工程生成链路

项目只有一条工程生成链路：源码是不可变 `ProjectSnapshot`，版本字段是 `sourceRevision`；Agent 用工程工具编辑 `frontend` / `fullstack` 模板；Vivari 在独立来源预览；发布时浏览器内生产构建，再把预构建产物上传到 `/v1/prebuilt/releases`，部署到 Pages / Worker / D1。

当前实现与模块依赖以 [技术方案索引](./docs/技术方案/README.md) 为准。两套生成工程在 `templates/{frontend,fullstack}/`，各自独立 workspace 和锁文件；独立浏览器运行时在 `runtimes/vivari-host/`。不要为模板增加指向 Atoms 主仓库或宿主源码的依赖。单文件 HTML、Design、`atoms.db`、旧模板/种子和旧发布 API 已删除，不要再引入兼容分支。

工程模板由 Agent 用 `init_project` 决定，不提供用户模板选择器；需求模糊时先调用 `ask_user` 并持久化问题。

## 技术栈

版本以 `pnpm-lock.yaml` 为准；下表写主版本，升级需同步本表。

| 层 | 选型 |
| --- | --- |
| 语言与工具链 | TypeScript 5.9（`strict` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax` + `isolatedModules`）、Node ≥ 22、pnpm 10.26.0 workspace、全仓 ESM |
| 前端 | React 19、react-router 8、Zustand 5（**只管内存/UI 态**）、Tailwind CSS v4（`@tailwindcss/vite`）、lucide-react、highlight.js（Code 只读视图） |
| 聊天与交互原语 | `@assistant-ui/react` 0.15 + `@assistant-ui/react-markdown` 0.14（消息流 / Composer / 附件 / Markdown）；Radix UI primitives：dialog、dropdown-menu、popover、select、switch、tabs、tooltip |
| 构建 | Vite 7 + `@vitejs/plugin-react`（studio）；tsup（`@atoms/agent-loop` 产 ESM + d.ts 到 `dist`）；其余 package 纯 TS 源码直出（exports 指向 `src/*.ts`） |
| 本地持久化 | Dexie 4 + dexie-react-hooks（组件只用只读 `useLiveQuery`，写操作一律经 `store/*`） |
| Agent 运行时 | `@atoms/agent-loop`（vendored）；Provider 覆盖 OpenAI Chat Completions / Responses / Anthropic 三协议；SDK 自带依赖 `@modelcontextprotocol/client`、`acorn`、`ajv`、`yaml` |
| 服务端 | Cloudflare Workers + Hono 4、Workers Static Assets（SPA fallback）、D1、Rate Limiting binding（降级 Cache API）、wrangler 4 |
| 测试 | vitest 5（仓库根统一 `vitest run`）、`@testing-library/react` + jsdom（组件）、`fake-indexeddb`（SDK 浏览器侧测试）、`node scripts/check-architecture.mjs`（分层边界） |
| 部署 | Cloudflare：Studio、publish、mcp-demo 三个平台 Worker；publish 带平台 D1。工程全栈另按应用创建 Pages / Worker / D1。无 Docker、无服务端 LLM 代理 |
| 工程模板 | 独立 pnpm workspace（Node ≥22.12、pnpm 10.26.0、Vite 7、React 19、TypeScript 5.9、Zustand 5、Radix UI、Tailwind CSS 4）；仅全栈模板增加 Hono 4 + Wrangler 4 + Cloudflare Worker/D1 |
| 工程预览与发布 | `@vivari/core@1.14.1` 独立宿主；浏览器内 Vite 构建，预构建产物上传给 publish Worker，再部署到 Pages / Worker / D1。没有云端构建容器、Worker for Platforms 网关或共享应用后端 |

**选型纪律**：不引入第二套 UI 框架、状态库、路由、构建器、CSS 方案或数据库访问层；不引入第二套聊天框架或 headless 组件库；新增依赖前先确认它不与既有能力重叠。工程模板用 `import.meta.glob(..., { query: "?raw" })` 读取，不走构建插件；模板只使用自身 package.json 和锁文件声明的依赖，不让生成工程引用 Atoms 内部实现。

## UI 组件约定

- **聊天与 Composer 用 `@assistant-ui/react` primitives**：`AssistantRuntimeProvider` + `useExternalStoreRuntime` 驱动 `ThreadPrimitive` / `ComposerPrimitive` / `AttachmentPrimitive`，Markdown 走 `@assistant-ui/react-markdown` 的 `MarkdownTextPrimitive`。不手写消息列表、滚动跟随、输入框、附件条与停止/发送按钮。
- **运行时只做投影**：Dexie 消息、agent-loop 流式增量与队列状态经 `message-adapter`（`Message` → `ThreadMessageLike`）喂给 `useExternalStoreRuntime`；**不把权威会话 / 文件 / 队列状态搬进 assistant-ui 自己的 store，也不另建镜像**。步骤卡、执行时间线等自定义内容挂在 `metadata.custom` 上，由自定义消息组件渲染。
- **弹层与控件用 Radix primitives**：Dialog（Connectors / Model / Publish / 用量等弹层）、DropdownMenu（项目菜单、版本历史、`…` 菜单）、Popover、Select、Switch、Tabs（Preview / Code）、Tooltip。按命名空间引入（`import * as Dialog from "@radix-ui/react-dialog"`）。焦点循环、Esc 关闭、键盘可达与 aria 交给 Radix，**不用 `<div>` 模拟弹层/菜单**。
- **样式仍归本仓库**：Radix / assistant-ui 只提供行为与无障碍，视觉按工作台组件现有 tokens 与 Tailwind v4 实现，不引入它们的默认主题样式。

## 文档基线

- 当前实现与模块依赖以 [技术方案索引](./docs/技术方案/README.md) 及其 `01`–`09` 模块文档为准。旧方案文档只存在于 git 历史，不再作为实现依据。
- 改动跨模块契约时，同步更新对应模块文档、本文件与 `scripts/check-architecture.mjs`。

## 工作约束

- 保持已确认的 UI/UX 与业务语义。结构重构不等于功能改写。
- **产品尚未上线，没有历史包袱。只维护当前代码、API、数据库与文件格式；不保留旧版本兼容分支、迁移、旧路径 re-export、废弃别名或旧入口。** 变更时直接更新所有调用方、测试和文档。
- 不提交代码，不覆盖或丢弃已有修改，除非用户明确要求。
- **非 UI 代码一律 TDD**（红 → 绿 → 重构），范围与流程见「测试与 TDD」。UI 组件不强制 TDD。
- 只用「技术栈」表里的既有库，不引入替代品。**不要重写 vendored 的 `@atoms/agent-loop`**（会话 / 流式 / Provider / MCP / 上下文）；需要产品行为时用组合（SessionPort、工具注册、Provider 工厂），**不要覆盖 `session.start/close/...` 注入行为**。
- 不引入第二套模型执行循环、队列调度者或数据库状态镜像。Zustand 只管内存/UI 状态，Dexie 是唯一持久层。
- 常规实施、只读检查和可逆修复直接推进；不要增加无依据的用户确认。
- 代码/配置/命令只用 ASCII 直引号；工具调用与脚本用绝对路径；源码文件 kebab-case、React 组件 PascalCase；错误一律抛带 `code` 的 `Error`；注释只在「为什么」不显然时写。

## 仓库分层

| 目录 | 职责 |
| --- | --- |
| `apps/studio/src/` | 工作台 SPA：页面、交互、Agent 编排、预览、构建与发布客户端 |
| `packages/agent-loop/src/` | vendored 通用会话、模型协议、工具调度、Journal、上下文与平台宿主（不认识 Atoms 产品） |
| `packages/connector-spec/src/` | Connector 类型、配置字段与校验；内置实现不在这里 |
| `workers/publish/` | Hono + D1：`/v1/prebuilt/*` 预构建发布、Cloudflare 部署驱动、限流配额 |
| `templates/` `runtimes/vivari-host/` | 可独立导出的双模板与隔离 Vivari 预览宿主；有各自锁文件，不属于根 workspace |
| `workers/mcp-demo/` | 演示 MCP Server（只读工具 + CORS），无状态无 DB |
| `scripts/` | `deploy.mjs`、架构检查与模板/架构测试 |

依赖：`apps/studio` → `@atoms/agent-loop` 与 `@atoms/connector-spec`。`workers/*` 不依赖任何 `@atoms/*` workspace 包。**跨包只用公共入口**，不引用别包的 `src/` 或 `dist/`；Studio 不能 import Worker，Worker 不能 import Studio、Agent 或 Connector 包。

## 模块归属

- Studio `agent/`：工程提示词、Session 编排、Project tools、Provider 工厂、阶段、用量、任务命名。`agent/runner.ts` 接入原有会话，不新建模型循环。
- Studio `agent/project-tools.ts`：工程模板决策、`ask_user`、多文件编辑；写入权限为“除 node_modules / dist / .git / pnpm-lock.yaml 外全部允许”。工程版本在 `store/project-snapshot.ts`。
- Studio `store/`：Dexie schema 与各领域 store；组件不直接调 Dexie（只读钩子 `useLiveQuery` 除外）。
- Studio `features/`：`workspace` / `preview` / `code` / `connectors` / `publish`；没有 design 或 templates 页面。
- Studio `pages/`：Home、Projects、Workspace、FullPreview。
- `workers/publish`：`routes/prebuilt.ts` 与 `lib/{errors,owner,slug,rate,cors,prebuilt-deployment,cloudflare-deploy}`；鉴权、限流、预构建上传与 D1 访问都在 Worker 侧。

## 必须保持的业务边界

- **LLM 接入**：用户自填 API URL + Key + Model，浏览器直连；无服务端模型代理。API Key 只存本机 IndexedDB（`settings.model`），**永不**进入 `messages`、工程快照、导出文件、日志或报告。
- **工程产物**：源快照和导出是完整工程。纯前端可只用本机数据，全栈通过 Hono API 与项目绑定。Agent 可修改除 node_modules、dist、.git 目录与 pnpm-lock.yaml 外的项目文件；路径安全与 5 MiB / 500 文件上限仍强制。
- **工程预览沙箱**：Studio、Vivari 宿主与应用预览必须是不同来源；预览页的 `allow-same-origin` 仅在自己的独立来源内，绝不允许与 Studio 同源。宿主与预览输出 `Cross-Origin-Opener-Policy`、`Cross-Origin-Embedder-Policy`；为 Vite 模块识别保留同源 `Referrer-Policy`，不用 `no-referrer`。预览中间件与 `/preview/5173/` 前缀是 Vivari 必需协议，升级 SDK 重跑真实冒烟。
- **发布鉴权**：`/v1/prebuilt/*` 要 `X-Atoms-Publish-Key`；已有站点要 `X-Atoms-Owner-Token`；POST/rollback 要 `Idempotency-Key` 或 `expectedGeneration`。首次发布返回一次 `ownerToken`。这不是账号体系。
- **限流与缓存**：预构建写限流 30 次/分（`RL_PUBLISH`），binding 不可用时降级 Cache API / 内存；发布路由 `Cache-Control: no-store`。
- **版本与发布**：`sourceRevision` 是唯一源码版本；恢复也会生成新 revision；**只有用户显式 Publish / Update 才改变线上**。工程发布以同一源码快照在浏览器内构建纯前端或全栈资源。当前迁移直接提交到应用 D1，没有兼容审查。不要自动发布预览或 `ask_user` 的回复。
- **时间**：统一 ISO 8601 字符串，云端由服务端时钟生成。
- **诚实边界**：全栈模板的 Hono API 与 D1 公开可读写、无登录鉴权；不要存放敏感数据，也不要在文档或报告里把它描述成有权限体系。

## 测试与 TDD

**范围**：所有不含 JSX / 样式的代码 —— `packages/*`、`workers/*`、`scripts/*`，以及 `apps/studio/src/` 下的 `agent/`、`store/`、`lib/`。`features/`、`pages/` 等 UI 组件不强制 TDD。

工程链路还包含独立模板单测（`templates/*` 在自己的 workspace 内执行）与 `runtimes/vivari-host/*.test.mjs`。根 `pnpm check` 已包含宿主的单测；真实 Chrome 冒烟和带网络安装的测试单独运行，不当作离线单测结果。改变模板依赖、锁文件、Vivari 版本、预览前缀或响应策略时先加失败断言再修复，真实浏览器失败必须保留证据。

**流程（红 → 绿 → 重构）**：

1. 先在同目录写 `*.test.ts`（vitest），断言**行为与契约**：输入输出、错误码、边界、失败路径。
2. 运行它，确认**因为缺少实现而失败**（不是拼写或导入错误）。
3. 写最小实现让它通过，再重构；全程保持测试绿。

**硬性要求**：

- 不允许先实现再补测试；**修 bug 先写能复现该 bug 的失败测试**，再改实现。
- 纯移动 / 提取 / 重命名 / 改签名不写新测试，用既有测试证明行为不变。
- 断言行为，不断言私有实现细节；不用 `toMatchSnapshot` 代替显式断言；一个测试只验证一件事。
- 契约变更（错误码、字段名、API 形状、版本语义）必须先改测试，再改实现与文档。
- 边界规则（`scripts/check-architecture.mjs`）本身也走 TDD：新增禁止项先在 `scripts/architecture.test.ts` 写失败断言。
- 测试不依赖网络、真实模型或付费凭据；需要模型行为时用协议夹具，需要 IndexedDB 时用 `fake-indexeddb`。

UI 组件用 `@testing-library/react` + jsdom 写交互行为测试（不测实现细节）；弹层 / 菜单的焦点循环与 Esc 关闭至少各有一条用例。

## 部署与 Cloudflare 资源

**本机已完成 wrangler 授权**（`npx wrangler whoami` 可用，账号具备 `workers_scripts` / `d1` / `secrets_store` 等写权限）。可以直接用 `npx wrangler` 创建 Cloudflare 资源并部署，**不需要再向用户索要登录或账号授权**。

常用命令（在对应子包目录下执行）：

```sh
npx wrangler d1 create atoms-db                          # 首次：把返回的 database_id 填进 workers/publish/wrangler.jsonc
npx wrangler d1 migrations apply atoms-db --local        # 本地
npx wrangler d1 migrations apply atoms-db --remote       # 线上
npx wrangler secret put PUBLISH_KEY                      # 值由用户提供，交互式输入
npx wrangler secret put CF_DEPLOY_TOKEN
npx wrangler secret list
npx wrangler deploy
```

- 完整部署顺序走 `pnpm deploy`（`scripts/deploy.mjs`：remote migrate → publish → mcp-demo → studio 构建 → studio，失败即停）；单步调试或补建资源时直接用 `npx wrangler`。
- `pnpm deploy` 只覆盖平台基础资源（publish、mcp-demo、Studio）。Vivari 的 `atoms-vivari-host` / `atoms-vivari-preview` Pages 需另行构建部署；每应用的 Pages / Worker / D1 由 `/v1/prebuilt/releases` 在发布时创建。
- 首次部署前置：`d1 create` → 填 `database_id` → 设 `PUBLISH_KEY` / `CF_DEPLOY_TOKEN` → 设 `STUDIO_ORIGIN`、`CF_ACCOUNT_ID`、`CF_WORKERS_SUBDOMAIN` → `pnpm deploy` → 写 studio 的 `VITE_PUBLISH_URL` / `VITE_MCP_DEMO_URL` 并重新构建部署。
- **部署前先让 `pnpm check` 通过**（至少 typecheck + 相关测试），不部署未验证的代码。
- **可以直接做**：建 D1 库、应用迁移、部署 / 更新 Worker、列 secret、调整 `wrangler.jsonc` 的绑定与变量。
- **必须先向用户确认**：删除 D1 库或 Worker、`secret delete`、覆盖已有线上 secret、任何 `--force`、清空线上数据、`wrangler d1 execute` 的写操作（迁移除外）。
- **密钥纪律**：secret 值只在交互输入或进程环境变量中传递；不写进仓库、脚本、命令、报告或日志；`.dev.vars` 不入库（只提交 `.dev.vars.example`）。部署报告只写 secret 名称，不写值。
- `wrangler.jsonc` 里的 `database_id` 是账号内资源标识，可以提交；`compatibility_date` 变更需说明理由。

## 验证

使用 Node 22+、pnpm 10.26.0 和锁定依赖：

```sh
pnpm install
pnpm check:architecture
pnpm check
```

`pnpm check` = 架构边界 → 构建 → 类型 → 单元测试。仅做小范围改动时先跑相关测试；跨模块或结构改动需要完整检查。`@atoms/agent-loop` 由 tsup 产出 `dist`（导出指向 `dist/*.js`），**typecheck / 运行前先 `pnpm --filter @atoms/agent-loop build`**；tsup 会清空 `dist`，不要同时构建 SDK 与依赖它的测试。

- 本地端口固定：studio `5173`、publish `8787`、mcp-demo `8788`；工程预览宿主 `5190`、应用预览 `5191`，与 Studio 不同来源，不要共用端口。模板的开发服务器运行在 Vivari 虚拟地址 `127.0.0.1:5173`，不是主机端口。
- 单元测试从仓库根 `vitest run` 跑（覆盖 `packages` / `workers` / `apps` / `scripts` 的 `*.test.ts`），纯函数优先。TDD 循环中先只跑目标文件：`pnpm exec vitest run <路径>`，确认红 → 绿后再跑全量。
- 仍需真实环境验证的边界见 [09 · 测试与运行](./docs/技术方案/09-测试与运行.md) 的已知边界；单元测试不替代真实 Cloudflare 部署、浏览器矩阵和付费模型回归。
- 真实模型调用会计费：默认使用协议夹具，不主动扩大付费调用；如获授权，凭据按进程环境传入，**不要在命令、报告或源码中打印 Key**。
- 不把模拟视口或桌面浏览器结果称为真实手机 / 低内存实机证据。

完成后报告实际修改、验证命令与结果、仍存在的验收限制。不要把「服务在运行」当作任务完成，也不要通过跳过或降低断言让报告变绿。
