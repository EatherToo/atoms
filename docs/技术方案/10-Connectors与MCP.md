# 10 · Connectors 与 MCP

> 依赖：04
> 产出：`packages/connector-spec`、`features/connectors/{ConnectorsModal,ModelDialog,McpDialog,registry,mcpClient}`、`workers/mcp-demo`
> 吸收 P0 修订：无

---

## 1. 目标与边界

**做**：Connector 类型契约；内置注册表（模型服务 / MCP 服务 / 规划中占位）；模型设置弹层（含测试连接）；MCP 设置弹层与客户端；Agent 工具注册与确认；演示 MCP Server。

**不做**：第三方插件代码加载（内置注册表固定）；OAuth 授权流；服务端插件宿主；支付 / GitHub / Supabase 的真实集成（仅占位卡）；LLM 代理层（R10 搁置）。

---

## 2. Connector 契约（`@atoms/connector-spec`）

```ts
export type ConnectorKind = 'model' | 'mcp';

export interface ConfigField {
  key: string;                 // 'baseUrl' | 'apiKey' | 'model' | 'protocol' | 'url' | 'headers'
  label: string;
  type: 'text' | 'password' | 'url' | 'select';
  required: boolean;
  secret?: boolean;            // true → 密码框、回显掩码；不进日志/导出/发布 HTML
  placeholder?: string;
  defaultValue?: string;
  options?: { value: string; label: string }[];
  help?: string;
}

export interface ConnectorTestResult { ok: boolean; message: string; latencyMs?: number; detail?: string }
export interface ToolDescriptor { name: string; description: string; inputSchema: unknown; effect: 'read' | 'write' }

export interface ConnectorDefinition {
  id: string;                  // 'model.openai-compatible' | 'mcp.http'
  kind: ConnectorKind;
  name: string;                // 卡片标题（中文）
  subtitle: string;            // 英文/副标
  description: string;         // 两行内
  icon: string;                // 内置图标 key
  configSchema: ConfigField[];
  test(config: Record<string, string>): Promise<ConnectorTestResult>;
}
```

**实例持久化**（Dexie `settings`）：
- `model = { connectorId, protocol, baseUrl, apiKey, model, updatedAt, verified? }`
- `mcpServers = [{ id, name, url, headers?, enabled, tools?: ToolDescriptor[], lastTest?: ConnectorTestResult }]`

**内置注册表固定**（`registry.ts` 常量数组），本期不支持加载第三方插件代码。

---

## 3. Connectors 弹层

居中弹窗 680px，圆角 16，标题 `Connectors` + 右上 `×`；遮罩 `rgba(0,0,0,.32)`；`Esc` / 点遮罩关闭。**无搜索框**（卡 ≤ 8 张，改为分组）。

### 3.1 分组

**已可用**（2 列卡片网格；卡片：左 34px 图标方块、名称 14px/600、两行 12.5px 灰描述、右上状态点）：

| 卡片 | 描述 | 状态 |
| --- | --- | --- |
| **模型服务** `Model Service` | `填写 API URL 与 Key，连接 OpenAI 兼容、Responses 或 Anthropic 端点；Agent 在你的浏览器里直连。` | 未配置 / 已配置（模型名）/ 未验证 |
| **MCP 服务** `MCP Server` | `连接 Streamable HTTP MCP 服务器，把工具挂到 Agent 上（生成时调用）。` | 未连接 / 已连接 N 个工具 / 异常 |

**自定义**：卡片 **自定义 MCP 服务**（`+ 添加服务器 URL`）。

**规划中**（灰卡不可点，右上角小标签 `规划中`）：

| 卡片 | 描述 |
| --- | --- |
| Stripe 支付 | `收取付款与订阅；financial 契约已预留（per-call 授权 + 金额上限），本期未接入。` |
| GitHub 同步 | `把生成的单文件应用导出为仓库并同步。` |
| Supabase 后端 | `为应用接入数据库、登录与存储。` |

点击可用卡 → 进入对应配置弹层（叠在 Connectors 之上，返回箭头回 Connectors）。
入口：首页工具连接条、`Connectors` 导航项、`?modal=connectors` 深链。

---

## 4. 模型服务（`model.openai-compatible`）

### 4.1 配置弹层字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| 协议 | select | `OpenAI 兼容（Chat Completions）`（默认）/ `OpenAI Responses` / `Anthropic` |
| Base URL | url，必填 | 占位随协议变化；可填任何兼容端点/中转 |
| API Key | password，必填，`secret: true` | 眼睛切换显示；**编辑时只显示末 4 位 + 可重填**（不回显完整值） |
| 模型 | text，必填 | 带常见模型名 datalist 建议，可任意输入 |
| 测试连接 | button | 见 §4.2 |

安全说明文案：`Key 仅保存在此浏览器的本地存储（IndexedDB），不会上传到任何服务器；请只在你自己的设备上使用。` + `清除配置` 按钮。

补充提示（常驻小字）：`浏览器直连需要端点支持跨域（CORS）。OpenAI 官方端点不支持；Anthropic 由本应用自动附加浏览器访问头；本地 Ollama 需设置 OLLAMA_ORIGINS=*。`

### 4.2 测试连接

```ts
async function testModelConfig(cfg: ModelConfig): Promise<ConnectorTestResult>
```

- 用 `buildProvider(cfg)`（与 Agent 同一个工厂）发一条极小请求：`max_tokens: 8`、内容 `ping`。
- 成功：`✓ 连接成功 · 412ms · 模型回复："pong"`。
- 失败：按 `mapProviderError`（`04` §2.1）给可读错误；CORS 失败时提示「换用支持浏览器跨域的端点」。
- 保存策略：**允许保存但标「未验证」**（状态点灰）；测试成功变绿。

### 4.3 密钥处理

- 存储：`settings.model.apiKey`（IndexedDB）。
- **永不**进入：`messages` / `versions` / `appData` / 发布 HTML / 导出文件 / 项目导出 JSON（`03` §5.1）/ 日志。
- 掩码：`maskSecret(v) = '••••••' + v.slice(-4)`；弹层与 Connectors 卡片只显示掩码。
- `清除配置` → 删除 `settings.model`，状态回「未配置」。

---

## 5. MCP 服务（`mcp.http`）

### 5.1 配置弹层

- 已保存服务器列表：名称、URL、状态（`已连接 N 工具` / `未连接` / `异常`）、启用开关、`刷新工具`、`删除`。
- `添加服务器` 表单：名称（默认取 host）、URL（占位 `https://atoms-mcp-demo.<sub>.workers.dev/mcp`）、可选 Headers（JSON）。
- `测试连接` → `initialize` + `tools/list` → 展示工具列表（名称、描述、必填参数、read/write 标记）。
- 保存后启用。

### 5.2 客户端（`mcpClient.ts`）

基于 `@atoms/agent-loop/mcp` 的 `McpClientManager` / HTTP client（Streamable HTTP，浏览器 fetch）：

```
initialize → notifications/initialized → tools/list → tools/call
```

- 连接与工具发现结果缓存到 `settings.mcpServers[i].tools`（可手动刷新）。
- 若 agent-loop 的 MCP Client 不可用 → 自写最小 JSON-RPC over fetch 客户端（`initialize` / `tools/list` / `tools/call` 三个方法）。
- 错误区分：预检失败（CORS）/ 网络失败 / JSON-RPC error（`-32601` 方法不存在 / `-32602` 参数错误）/ 超时（10s）。

### 5.3 Agent 集成

- 启用服务器时把工具适配为 Agent 工具：名称 `mcp__<server>__<tool>`，描述来自 `tools/list`，`inputSchema` 原样透传。
- 加入当前 Session 工具表（`04` §5.1 step 3）。
- **写工具确认**：`effect === 'write'` 或名称含写语义（`create|update|delete|write|post|send`）→ 在聊天里先弹确认卡（`允许调用` / `拒绝`）。本期演示服务器只有只读工具，因此 P0 路径是只读直通；写工具确认卡为已实现但未触发状态。
- 只读工具直接执行 → 生成工具卡（名称、入参摘要、结果摘要截断 200 字符、耗时）。
- 工具失败 → Agent 基于常识继续完成并在说明中注明（prompt §3.7）。

### 5.4 演示服务器 `atoms-mcp-demo`

无状态、无 DB、内嵌 mock 数据、零依赖。

- 端点 `POST /mcp`（JSON-RPC 2.0，单请求单 JSON 响应）。
- `OPTIONS` 预检 + CORS：
  ```
  Access-Control-Allow-Origin: *
  Access-Control-Allow-Headers: content-type, accept, mcp-protocol-version, mcp-session-id
  Access-Control-Allow-Methods: POST, GET, OPTIONS
  ```
- 支持方法：`initialize`、`notifications/initialized`（`202`）、`ping`、`tools/list`、`tools/call`。
- `protocolVersion` 回显客户端请求版本（默认 `2025-03-26`）。
- 工具（全部 `effect: 'read'`）：

| 工具 | 入参 | 返回 |
| --- | --- | --- |
| `venue_search` | `{ query?, date?, type? }` | 场地/摊位余量列表（JSON 文本） |
| `booth_types` | `{}` | 摊位类型与价格 |
| `event_almanac` | `{ month? }` | 当月活动 / 天气提示（mock） |

- `tools/call` 返回 `{ content: [{ type: 'text', text: '<JSON 字符串>' }] }`。
- 错误用标准 JSON-RPC error（`-32601` 方法不存在、`-32602` 参数错误、`-32700` 解析失败）。

### 5.5 用途演示

用户在 Home 配好 MCP 后输入「做一个周末市集摊位预约页，余量数据用工具查一下」→ Agent 调 `venue_search` → 聊天出现工具卡 → 生成的页面内置真实查询结果（静态数据渲染）。**生成的页面本身不调用 MCP**。

---

## 6. 验收标准

1. Connectors 弹层：2 张可用卡 + 1 张自定义卡 + 3 张规划中灰卡；规划中卡片不可点。
2. 模型设置：协议 / Base URL / Key / 模型四项可填；补充提示说明了 CORS 限制。
3. `测试连接` 成功显示延迟与模型回复；失败按 401 / 404 / CORS / 超时给不同可读提示。
4. API Key 编辑时只显示末 4 位；`清除配置` 后状态回「未配置」，且 Key 从 IndexedDB 消失。
5. 项目导出 JSON / 发布 HTML / 导出 HTML / 日志中搜索 Key 无命中。
6. 添加 `atoms-mcp-demo` → 测试连接 → 列出 3 个工具（含必填参数）。
7. 对话「用工具查一下余量」→ 聊天出现工具卡（名称/入参/结果/耗时）→ 生成页面含查到的数据。
8. MCP 服务器不可达 → 错误卡明确写「预检失败（CORS）」或「网络失败」；Agent 继续完成并注明。
9. 禁用某 MCP 服务器后，新会话不再出现其工具。
