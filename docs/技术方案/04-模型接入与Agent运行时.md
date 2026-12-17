# 04 · 模型接入与 Agent 运行时

> 依赖：02 · 03
> 产出：`agent/{provider,prompt,runner,steps,usage,context}.ts`
> 吸收 P0 修订：R7（patch 优先的输出契约）

---

## 1. 目标与边界

**做**：按用户设置构造 Provider；为每个项目维护一个 Session；系统提示词；上下文拼装与裁剪；阶段（steps）事件映射；工具（MCP）注册；错误映射；abort；用量统计。

**不做**：产物提取/校验/后处理（在 05）；patch 应用（在 05/07）；UI 渲染（在 11）；MCP 客户端实现（在 10，本模块只消费其工具定义）。

---

## 2. Provider 工厂

```ts
// agent/provider.ts
export type Protocol = 'openai-chat' | 'openai-responses' | 'anthropic';

export interface ModelConfig {
  connectorId: 'model.openai-compatible';
  protocol: Protocol;
  baseUrl: string;
  apiKey: string;        // secret
  model: string;
  updatedAt: string;
  verified?: boolean;    // 「测试连接」是否通过
}

export function buildProvider(cfg: ModelConfig, opts?: { signal?: AbortSignal }): Provider
```

映射：

| protocol | Provider | 端点 | 鉴权头 |
| --- | --- | --- | --- |
| `openai-chat` | `OpenAIChatProvider` | `POST {baseUrl}/chat/completions`，`stream: true` | `Authorization: Bearer <key>` |
| `openai-responses` | `OpenAIResponsesProvider` | `POST {baseUrl}/responses`，`store: false` | 同上 |
| `anthropic` | `AnthropicProvider` | `POST {baseUrl}/v1/messages` | `x-api-key` + `anthropic-version` + `anthropic-dangerous-direct-browser-access: true` |

**`baseUrl` 归一化**（`normalizeBaseUrl`）：去尾部 `/`；若用户填了完整 `/chat/completions` 或 `/responses` 或 `/v1/messages`，剥离到 base（容错）；若末尾是 `/v1` 且 protocol 为 `anthropic`，剥离 `/v1`（避免 `/v1/v1/messages`）。

**`测试连接` 与 Agent 走同一个 `buildProvider`**，保证一致性。

### 2.1 错误映射

```ts
export function mapProviderError(err: unknown): { code: string; message: string; hint?: string }
```

| 现象 | code | message | hint |
| --- | --- | --- | --- |
| 401 / 403 | `AUTH` | API Key 无效或无权限 | 打开模型设置检查 Key 与协议 |
| 404 | `NOT_FOUND` | Base URL 或模型名错误 | 检查地址是否含多余路径、模型名是否正确 |
| 429 | `RATE_LIMIT` | 触发限流，稍后再试 | — |
| 400（含 `model` 字段错误） | `BAD_REQUEST` | 请求被端点拒绝 | 显示端点返回的原始 message（截断 300 字） |
| `TypeError: Failed to fetch` | `CORS_OR_NETWORK` | 网络失败，或该 API 地址不允许浏览器跨域（CORS）访问 | ① 确认地址可访问 ② 换用支持浏览器跨域的端点（多数中转/聚合服务与本地 Ollama 开启 CORS 后可用） |
| 模型请求超过 30 分钟 / 流中断 | `TIMEOUT` | 生成超时 | 点「再试一次」 |
| `AbortError` | `ABORTED` | 已停止 | — |

**不自动重试**（用户点 `再试一次`）；仅产物解析失败自动重试 1 次（见 05 §7）。

> ⚠️ 已知限制（R10 搁置）：OpenAI 官方端点不支持浏览器跨域，Anthropic 需 `anthropic-dangerous-direct-browser-access`（Provider 自动加），本地 Ollama 需 `OLLAMA_ORIGINS=*`。本期不做端点清单与代理层，用户需自行选择支持的端点。

---

## 3. 系统提示词

`agent/prompt.ts` 导出 `buildSystemPrompt(opts)`，返回完整字符串。结构：

### 3.1 角色

> 你是 Atoms 的应用生成 Agent，把用户的想法变成一个能直接运行的纯前端页面。

### 3.2 输出契约（两种模式）

**A. 生成 / 整文件重写**：
1. 先用 1–3 句中文说明你要做什么 / 改了什么。
2. 然后输出**恰好一个** ```` ```html ```` 代码块，包含完整 `<!doctype html>…</html>`。
3. 不要其它代码块；不要省略、不要 `...`、不要写「其余不变」。

**B. 定向修改（默认，优先）**：输出一个 `<atoms-patch>` 块（协议见 `05` §4），内含 1–8 个 patch，每项指明 `fid` 与新的 `html`；可选 `css` 追加到设计样式块。**仅当无法用 patch 表达**（新增大区块、重排整体布局、重做视觉）时才退回模式 A。

> 修改轮默认走 B；首轮生成只能走 A。

### 3.3 应用约束

- 单文件，**不超过 48KB**。CSS 放 `<style>`，JS 放 `</body>` 前的 `<script>`；图片全部内联 SVG / CSS 渐变 / emoji。
- 不引外部 CDN / 字体 / 图片 / 接口。
- 生成的应用不能直接 fetch 或读取 API Key；Studio 预览通过宿主桥提供 `atoms.ai.chat(messages)`：接收 system / user / assistant 文本消息（最多 32 条、总计 ≤ 32000 字符），使用 Studio Connectors 中配置的模型，Promise 返回最终文本。该桥仅 Studio 预览可用，发布页没有 `atoms.ai`；生成代码必须 try/catch 并回退到本地台词。不要伪造 `atoms.connector`、模型路径扫描或「应用设置」入口。
- 不用 `fetch` / `XMLHttpRequest` / `WebSocket` / `EventSource` / `alert` / `confirm` / `prompt`。
- 所有表单 `submit` 里 `preventDefault()`。
- 移动端响应式（≤480px 单列）；键盘可操作；明确的空态与错误提示。

### 3.4 标记契约

- 每个可交互或语义元素带唯一 `data-fid="kebab-case"`（如 `cta-book`、`field-name`、`btn-delete`）。
- 独立视图 / 区块带 `data-page="中文名"`。
- 颜色 / 圆角 / 字号集中在 `<style>` 顶部 `:root{--primary;--bg;--surface;--text;--muted;--radius}`，全站使用变量。

### 3.5 数据契约（内置后端）

需要保存 / 共享数据时只用 `atoms.db`（预览时本地运行，发布后自动变成云端后端、跨设备共享，代码无需改动）：

```js
const col = atoms.db.collection('bookings');            // 名称 /^[a-z][a-z0-9_]{0,31}$/
await col.list();                                       // 全部（≤500 条）
await col.list({ where: { slot: 'A1' }, orderBy: ['createdAt', 'desc'], limit: 20 });
await col.count({ phone: '138…' });                     // 计数（是否已报）
const r = await col.insert({ name: '…', phone: '…' });  // → { …字段, id, createdAt, updatedAt }
await col.update(r.id, { name: '新名字', slots: atoms.db.inc(-1, { min: 0 }) });
await col.remove(r.id);
```

- `id` / `createdAt` / `updatedAt` 由存储层生成，不要写入。
- 字段名必须匹配 `/^[A-Za-z_][A-Za-z0-9_]{0,63}$/`，且不能是 `id` / `createdAt` / `updatedAt`（R2）。
- 名额 / 库存 / 计数 / 防超卖用 `atoms.db.inc(±n, { min? })`。
- 防重复报名在 `<head>` 末尾声明唯一约束：
  `<script type="application/json" id="atoms-backend">{"collections":{"bookings":{"unique":[["slot","phone"]]}}}</script>`
  唯一冲突时 `insert` / `update` 会 reject（`err.code === 'DB_UNIQUE'`），必须捕获并提示。
- 所有调用 `await` + `try/catch`，按 `err.code` 提示：`DB_VALIDATION | DB_UNIQUE | DB_LIMIT | DB_RATE_LIMITED | DB_NETWORK | DB_TIMEOUT`。
- 加载中显示轻量加载态；无数据时显示引导；写操作后刷新列表并给可见反馈。
- 禁止 `localStorage` / `sessionStorage` / `indexedDB`；禁止 `fetch` / `XHR` / `WebSocket`。
- 后端不可用时页面仍能展示（错误提示 + 保留已有内容）。

### 3.6 修改策略

- 优先输出 patch（模式 B），只改与目标 `fid` 相关的部分。
- **保留所有其它元素的 `data-fid` 不变**；不重做整体风格（除非用户要求）。
- 整文件路径下同样要求：与本次修改无关的内容与所有既有 `data-fid` 保持不变。

### 3.7 工具策略

若提供了工具，仅在需要真实数据 / 事实时调用，并基于结果生成页面；工具失败时基于常识继续完成并在说明中注明。**生成的页面本身不调用 MCP**。

### 3.8 `Build = 仅规划` 模式

只输出页面结构 / 交互 / 数据模型方案，**不输出** HTML 代码块也**不输出** patch（此时管线跳过 artifact 校验）。

---

## 4. 上下文拼装与裁剪

### 4.1 消息结构（沿用 v1.1 §6.2）

```
[system]      系统提示词
[history...]  最近 8 条对话（user/assistant 文本，各截 2K 字符；不含步骤卡原文）
[user]        本轮用户消息（+ 参考图）
              <current_app> 当前版本完整 HTML（仅当 draftVersion > 0）
```

`<current_app>` 块拼在最后一条 user 消息内：

```
<current_app>
以下是当前应用的完整 index.html（单文件），请在它基础上按本轮要求修改：
<!doctype html>
…
</current_app>
```

### 4.2 裁剪规则

| 条件 | 动作 |
| --- | --- |
| 总字符 ≤ 200K | 不裁剪 |
| 总字符 > 200K | 历史裁到最近 2 条；HTML 保留（不可裁） |
| 仍 > 200K（HTML 自身过大 + 长历史） | 保留 system + 最近 1 条 + HTML；并在 UI 提示「上下文过长，已精简历史」 |

> R12（HTML 放进固定前缀位置以命中 prompt caching、裁剪按 token 估算）已搁置。

### 4.3 首轮

首轮无 `<current_app>`（`draftVersion === 0`）。

---

## 5. Session 编排（`agent/runner.ts`）

```ts
export interface RunInput {
  projectId: string;
  text: string;
  images?: { id: string; mime: string; dataUrl: string }[];
  mode: 'build' | 'plan' | 'l2';      // l2 = Design 定向修改（见 07）
  l2Context?: L2Context;              // 仅 mode='l2'
}
export interface RunResult {
  ok: boolean;
  versionN?: number;
  error?: { code: string; message: string; hint?: string };
  aborted?: boolean;
}
export async function run(input: RunInput, hooks: RunHooks): Promise<RunResult>
```

### 5.1 流程

1. 读 `settings.model` → `buildProvider`；未配置 → 返回 `error.code = 'NO_MODEL'`（UI 打开模型设置）。
2. 取/建该项目的 `Session`（`createSession`）。
3. **工具注册**：仅当存在已启用的 MCP 服务器时，把其工具（`mcp__<server>__<tool>`）注册进会话。**不启用** agent-loop 内置的文件 / 终端类工具。
4. `session.start({ text, images })`；当前输入图片来自 `input.images`，历史消息图片随 `message.committed` 保留；订阅流式增量 → `hooks.onDelta`（驱动步骤卡与「正在生成」指示）。 模型 `reasoning.summary` 经 `hooks.onReasoning` 实时驱动「思考过程」；工具 step 在 execute 期间以 `running` 状态发布。
5. 工具调用事件 → `hooks.onToolCall` / `onToolResult` → 生成 `Step(kind:'tool')`。
6. 流结束 → 取完整文本 → 交 `05` 的产物管线（`processArtifact`）。
7. 成功 → `commitVersion`（03 §4.1）+ `usage`；失败 → `message.error`，不产生版本。
8. abort：`AbortController` 透传；若 agent-loop 不支持 `abort()`，在 fetch 层注入可中止 signal。

### 5.2 阶段（steps）映射

4 张阶段卡由管线事件驱动，**不是模型输出**：

| 阶段 | 开始事件 | 完成事件 |
| --- | --- | --- |
| ① 理解需求 | `session.start` 调用 | 收到首个流式 token（或工具调用事件） |
| ② 规划页面与数据 | 首 token 后 | 检测到 ```` ```html ```` 或 `<atoms-patch>` |
| ③ 编写 HTML / CSS / JS | 检测到代码块 / patch 块开始 | 流结束（finish） |
| ④ 校验与渲染预览 | 流结束 | 产物校验通过且版本入库 + iframe 渲染完成 |

- 若模型一轮纯文本无代码块也无 patch（如仅规划 / 问答）→ 阶段卡合并为 `已完成`。
- 若工具调用发生在首 token 前 → 在阶段 ① 下嵌套工具卡。

### 5.3 Step 数据结构

```ts
interface Step {
  id: string;
  kind: 'phase' | 'tool';
  // phase
  phase?: 'understand' | 'plan' | 'write' | 'verify';
  status: 'running' | 'done' | 'error';
  startedAt: number; endedAt?: number;
  // tool
  toolName?: string; argsPreview?: string; resultPreview?: string;  // 各截 200 字符
  error?: string;
}
```

`Show N more` 语义 → 卡片右侧 `展开 N 步 ▾`（聚合连续步骤，如 3 次重试）。

---

## 6. 用量统计（`agent/usage.ts`）

```ts
export function recordUsage(input: {
  kind: 'llm' | 'tool';
  promptTokens?: number; completionTokens?: number; calls?: number; toolCalls?: number;
}): Promise<void>
```

- 优先用 Provider 返回的 `usage` 字段；无则按字符数估算。
- 一次成功或失败的模型请求都记 `calls + 1`。
- 工具调用记 `kind:'tool'`, `toolCalls + 1`。
- 顶栏 pill：`今日 {calls} 次`；点击弹层展示今日模型调用次数、输入/输出 token、工具调用次数、重置时间（本地时区次日 0 点）+ 文案 `仅统计本机，无云端额度`。

---

## 7. 验收标准

1. 三种协议各配置一次，均能流式生成并入库版本。
2. `测试连接` 成功/失败提示可读；CORS 失败时提示指向「换用支持浏览器跨域的端点」。
3. 填错 Key → 401 可读错误卡 + `打开模型设置` 按钮；填错 URL → 404/CORS 可读错误卡。
4. 生成中点停止 → 立即停止流、已生成版本保留、消息区出现 `已停止`；随后可正常再发一条。
5. 生成中按 Return → 消息进入队列（显示 `排队中：{摘要} ×`），当前生成结束后自动发送；队列超过 3 条时拒绝并提示。
6. 上下文超 200K 字符时自动裁剪历史，UI 出现提示，且不丢当前 HTML。
7. 顶栏 `今日 N 次` 与实际请求数一致；跨天自动归零。
8. 配置 MCP 后，工具卡显示工具名、入参摘要、结果摘要、耗时；工具失败时 Agent 继续完成并在说明中注明。
