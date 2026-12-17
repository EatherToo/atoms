# Atoms · Agent 工作指南

本文件适用于整个仓库。先检查工作区和相关模块，再修改；不要凭旧对话中的路径猜测当前实现。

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
| 解析 | parse5 7（HTML 源位置切片，**不用正则扫全文**）、css-tree 3（CSS 解析与改写） |
| 服务端 | Cloudflare Workers + Hono 4、Workers Static Assets（SPA fallback）、D1（SQLite JSON 函数）、Rate Limiting binding（降级 Cache API）、wrangler 4 |
| 测试 | vitest 5（仓库根统一 `vitest run`）、`@testing-library/react` + jsdom（组件）、`fake-indexeddb`（SDK 浏览器侧测试）、`node scripts/check-architecture.mjs`（分层边界）、Playwright E2E（`pnpm test:e2e`） |
| 部署 | 全 Cloudflare：3 个 Worker（studio / publish + D1 / mcp-demo）+ 1 个 D1；无 Docker、无服务端 LLM 代理、无 Node 服务 |

**选型纪律**：不引入第二套 UI 框架、状态库、路由、构建器、CSS 方案或数据库访问层；不引入第二套聊天框架或 headless 组件库；新增依赖前先确认它不与既有能力重叠（例如不再引 ORM / 查询封装 / 第二个 IndexedDB 封装）。模板 HTML 用 `?raw` import，不走构建插件；Studio 以相对路径 `?raw` 导入 `seeds/**/*.html` 属于数据资产导入，架构检查仅对这一模式放行。生成产物本身**零依赖**（单文件 HTML + CSS + JS），不要给产物引入框架或运行时。

## UI 组件约定

- **聊天与 Composer 用 `@assistant-ui/react` primitives**：`AssistantRuntimeProvider` + `useExternalStoreRuntime` 驱动 `ThreadPrimitive` / `ComposerPrimitive` / `AttachmentPrimitive`，Markdown 走 `@assistant-ui/react-markdown` 的 `MarkdownTextPrimitive`。不手写消息列表、滚动跟随、输入框、附件条与停止/发送按钮。
- **运行时只做投影**：Dexie 消息、agent-loop 流式增量与队列状态经 `message-adapter`（`Message` → `ThreadMessageLike`）喂给 `useExternalStoreRuntime`；**不把权威会话 / 文件 / 队列状态搬进 assistant-ui 自己的 store，也不另建镜像**。步骤卡、执行时间线等自定义内容挂在 `metadata.custom` 上，由自定义消息组件渲染。
- **弹层与控件用 Radix primitives**：Dialog（Connectors / Model / Publish / 用量等弹层）、DropdownMenu（项目菜单、版本历史、`…` 菜单）、Popover、Select（模型 / 页面选择）、Switch、Tabs（Preview / Code）、Tooltip。按命名空间引入（`import * as Dialog from "@radix-ui/react-dialog"`）。焦点循环、Esc 关闭、键盘可达与 aria 交给 Radix，**不用 `<div>` 模拟弹层/菜单**；`11-工作台界面与交互规格.md` 的 Esc 顺序（关面板 → 退出 Design → 关弹层）在 Radix 的 `onOpenChange` 之上串接。
- **样式仍归本仓库**：Radix / assistant-ui 只提供行为与无障碍，视觉按 `11` §视觉规范的 tokens 与 Tailwind v4 实现，不引入它们的默认主题样式。

## 文档基线

- **实现以 `docs/技术方案/`（00–13）为准**；`docs/技术方案.md`（v1.1）只作历史参考，冲突时以拆分版为准。
- 基线 = v1.1 + **P0 修订 R1–R7**（`00-方案评审.md` §2），必须实现。
- **P1（R8–R18）与 P2（R19–R26）已搁置**：不实现，也不顺手"顺手修掉"。需要时按 `00-方案评审.md` §4 恢复并同步文档。
- 改动跨模块契约（`01-总览.md` §8 索引表中的任何一项）时，同步更新对应模块文档、本文件与 `scripts/check-architecture.mjs`。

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
| `apps/studio/src/` | 工作台 SPA：页面、交互、Agent 编排、预览宿主、发布客户端 |
| `packages/agent-loop/src/` | vendored 通用会话、模型协议、工具调度、Journal、上下文与平台宿主（不认识 Atoms 产品） |
| `packages/app-runtime/src/` | `atoms.db` 共用纯引擎（`engine/`）、三端 shim、`compose*Html`、桥消息与 CSP 常量（`protocol.ts`） |
| `packages/design-patch/src/` | parse5 + css-tree 纯函数：fid 扫描/补齐、`element-map`、L1 patch、patch 协议应用、L2 校验、元信息提取 |
| `packages/connector-spec/src/` | Connector 类型、配置字段与校验；内置实现不在这里 |
| `workers/publish/` | Hono + D1：发布管理、公开页 `/s/:slug`、应用数据后端、Discover、限流配额 |
| `workers/mcp-demo/` | 演示 MCP Server（只读工具 + CORS），无状态无 DB |
| `seeds/` `scripts/` | 模板与 Discover 种子 HTML；`seed.mjs` / `deploy.mjs` / 架构检查 |

依赖从页面/Worker 向引擎包向下：`apps/studio` → `@atoms/*`；`workers/publish` → `@atoms/app-runtime/engine` 与 `/protocol`。**跨包只用公共入口**，不引用别包的 `src/` 或 `dist/`。Worker 不得引入 DOM 相关子路径（`@atoms/app-runtime` 根入口），`engine/` 内不得出现 `document` / `window` / `localStorage` 等浏览器全局（架构检查会拦截）。

## 模块归属

- Studio `agent/`：系统提示词、Session 编排、产物管线（提取/校验/后处理/manifest 规范化）、patch 应用、Provider 工厂、阶段映射、用量。业务 prompt 与 HTML 校验属于这里，不进 SDK。
- Studio `bridge/`：`previewHost`（postMessage 收发与 `db:req` 处理）、`designBridge`、`consoleStore`。宿主只接受 `event.source === iframe.contentWindow` 的消息并校验负载。
- Studio `store/`：Dexie schema 与各领域 store；组件不直接调 Dexie（只读钩子 `useLiveQuery` 除外）。
- Studio `features/`：`home` / `workspace` / `preview` / `design` / `code` / `connectors` / `publish` / `templates`，各自拥有自己的组件与 hooks。
- `packages/app-runtime`：`engine/` 是三端语义基准（`query` / `validate` / `unique` / `valueKey` / `limits`），预览宿主、导出 shim 与 Worker 复用同一份；根入口的浏览器 shim 与 `compose*Html` 只做注入，不改产物其它字节。
- `workers/publish`：`routes/{releases,public,discover,appDb}` 与 `lib/{slug,validate,cors,manifest,backend,rate,query,owner,cache}`；鉴权、限流、配额与 D1 访问都在 Worker 侧闭环。
- 当前 `apps/studio`、`workers/*`、`packages/{app-runtime,design-patch,connector-spec}` 只有骨架占位入口，实现按对应模块文档补齐；`seeds/` 与 `scripts/seed.mjs`、`scripts/deploy.mjs` 同为骨架。

## 必须保持的业务边界

- **LLM 接入**：用户自填 API URL + Key + Model，浏览器直连；无服务端模型代理。API Key 只存本机 IndexedDB（`settings.model`），**永不**进入 `messages`、`versions`、`appData`、发布 HTML、导出文件、项目导出 JSON、日志或报告。
- **产物**：单文件 HTML（内联 CSS/JS）≤ 48KB；发布打包后 ≤ 64KB。生成应用禁止 `fetch` / `XHR` / `WebSocket` / `EventSource`，数据只经 `atoms.db`。Studio 预览额外提供宿主桥 `atoms.ai.chat(messages)`（宿主代调 `settings.model`，Key 不进 iframe；发布/导出产物没有该接口，生成代码必须回退）。
- **沙箱**：预览 `iframe sandbox="allow-scripts allow-forms allow-modals allow-popups"`，**不含** `allow-same-origin`，CSP `connect-src 'none'`；发布页 CSP 仅 `connect-src 'self'`。
- **三端一致**：预览（IndexedDB）/ 发布（D1）/ 导出（localStorage）共用同一套纯函数；云端 `where` 下推 SQL、`count` 用 `COUNT(*)`，**业务字段排序不下推**（取过滤后的行后内存排序，R3）。
- **名称与原子操作**：集合名 `COLLECTION_RE = /^[a-z][a-z0-9_]{0,31}$/`；字段名 `FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/`，保留字段 `{id, createdAt, updatedAt}`（R2）。`$inc` 条件必须写成 `json_type(...) IS NULL OR json_type(...) IN ('null','integer','real')`，并区分「字段类型不可增减」与「低于最小值」。
- **发布鉴权**：所有 `PUT` / `DELETE` 带 `X-Atoms-Publish-Key`；已存在 slug 的 `PUT` 与所有 `DELETE` 另带 `X-Atoms-Owner-Token`；种子走 `X-Seed-Token`（= `ADMIN_TOKEN`）独立通道（R1 / R6）。
- **限流**：Rate Limiting binding（发布管理写 30 次/分/IP、应用数据写 60 次/分/IP/应用、读 240 次/分/IP/应用）；binding 不可用时降级 Cache API 固定窗口，**不建 `app_rate` 表**（R3 / R4）。
- **缓存**：`GET /s/:slug` 为 `max-age=60, must-revalidate` + `ETag: "v{version}"`；manifest 不缓存；`/s/:slug/api/db/*` 全部 `no-store`（R5）。
- **响应与错误码**：统一 `{ok:true,data}` / `{ok:false,error:{code,message}}`。应用侧 `DB_VALIDATION · DB_UNIQUE · DB_LIMIT · DB_RATE_LIMITED · DB_NETWORK · DB_TIMEOUT`；发布侧 `INVALID_SLUG · SLUG_TAKEN · HTML_TOO_LARGE · INVALID_HTML · FORBIDDEN · NOT_FOUND · RATE_LIMITED · MANIFEST_INVALID · SEED_DATA_INVALID`。
- **修改链路**：修改轮优先 `<atoms-patch>` 定点替换，整文件输出为兜底（R7 / D10）；L1 确定性补丁不调模型、不产生 token。
- **版本与发布语义**：任何改变 HTML 的操作都产生新版本（上限 20，恢复旧版本也是新版本）；`draftVersion` 与 `publishedVersion` 独立；**只有用户显式 Publish / Update 才改变线上**；Update 只换 HTML / manifest / version，**不动线上数据**（`resetData` 与取消发布才重建 / 删除）。
- **时间**：统一 ISO 8601 字符串，云端由服务端时钟生成。
- **诚实边界**：发布页与数据 API 公开可读写、无登录鉴权（设计前提），只有集合白名单、字段/体积/条数上限、唯一约束、原子条件更新与限流；不要存放敏感数据，也不要在文档或报告里把它描述成有权限体系。

## 测试与 TDD

**范围**：所有不含 JSX / 样式的代码 —— `packages/*`、`workers/*`、`scripts/*`，以及 `apps/studio/src/` 下的 `agent/`、`bridge/`、`store/`、`lib/`。`features/`、`pages/` 等 UI 组件不强制 TDD。

**流程（红 → 绿 → 重构）**：

1. 先在同目录写 `*.test.ts`（vitest），断言**行为与契约**：输入输出、错误码、边界、失败路径。
2. 运行它，确认**因为缺少实现而失败**（不是拼写或导入错误）。
3. 写最小实现让它通过，再重构；全程保持测试绿。

**硬性要求**：

- 不允许先实现再补测试；**修 bug 先写能复现该 bug 的失败测试**，再改实现。
- 纯移动 / 提取 / 重命名 / 改签名不写新测试，用既有测试证明行为不变。
- 断言行为，不断言私有实现细节；不用 `toMatchSnapshot` 代替显式断言；一个测试只验证一件事。
- 契约变更（错误码、字段名、API 形状、版本语义）必须先改测试，再改实现与文档。
- **三端对拍**：`atoms.db` 的预览 / 发布 / 导出三条路径共用同一组用例；Worker 的 `where` 下推 SQL 与 engine 的内存 `applyQuery` 必须对拍一致（业务字段排序不下推）。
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
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret list
npx wrangler deploy
```

- 完整部署顺序走 `pnpm deploy`（`scripts/deploy.mjs`：remote migrate → publish → mcp-demo → studio 构建 → studio，失败即停）；单步调试或补建资源时直接用 `npx wrangler`。
- 首次部署前置：`d1 create` → 填 `database_id` → 设 `PUBLISH_KEY` / `ADMIN_TOKEN` → 设 `STUDIO_ORIGIN` → `pnpm deploy` → 写 studio 的 `VITE_PUBLISH_URL` / `VITE_MCP_DEMO_URL` 并重新构建部署 → `pnpm seed`。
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

- 本地端口固定：studio `5173`、publish `8787`、mcp-demo `8788`；共享端口的专项顺序执行。
- 单元测试从仓库根 `vitest run` 跑（覆盖 `packages` / `workers` / `apps` / `scripts` 的 `*.test.ts`），纯函数优先。TDD 循环中先只跑目标文件：`pnpm exec vitest run <路径>`，确认红 → 绿后再跑全量。
- **未验证的技术假设**（`00-方案评审.md` §6）：三协议浏览器直连流式、Session abort、MCP Streamable HTTP + 浏览器 fetch、D1 `json_set/json_extract/json_type`、opaque origin 下 postMessage 与 `getComputedStyle`、Rate Limiting binding 可用性。实现到相关模块时先做最小验证；不通过按文档降级（自写最小 Provider / fetch 层注入 `AbortSignal` / 自写 JSON-RPC 客户端 / 读-改-写 / 回退重挂 srcdoc / Cache API 计数），并把结论写回对应文档。
- 真实模型调用会计费：默认使用协议夹具，不主动扩大付费调用；如获授权，凭据按进程环境传入，**不要在命令、报告或源码中打印 Key**。
- 不把模拟视口或桌面浏览器结果称为真实手机 / 低内存实机证据。

完成后报告实际修改、验证命令与结果、仍存在的验收限制。不要把「服务在运行」当作任务完成，也不要通过跳过或降低断言让报告变绿。
