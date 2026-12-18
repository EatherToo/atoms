# 04 · Agent 运行时

Studio 的 Agent 在浏览器内运行，不经过平台模型代理。它组合通用包 `@atoms/agent-loop` 与 Studio 自己的提示词、工程工具、源码快照和聊天存储。

## 1. 模型配置

- 配置存于 Dexie `settings` 的 `model` 项：`protocol`、`baseUrl`、`apiKey`、`model` 等。API Key 不上传、不进入导出。
- `buildProvider` 支持三种协议：
  - `openai-chat` → `/chat/completions`，Bearer；
  - `openai-responses` → `/responses`，Bearer，`store: false`；
  - `anthropic` → `/messages`，`x-api-key`，带浏览器直连所需请求头。
- Base URL 会去掉尾部 `/` 和粘贴进来的接口路径；Anthropic 还会去掉尾部的 `/v1`。
- 浏览器直连受 CORS 约束；错误映射会区分鉴权、模型不存在、限流、服务端、网络/CORS 与超时。
- “测试连接”使用同一个 Provider，15 秒超时、极小输出预算；模型列表也可由配置页拉取。

## 2. 上下文与提示词

- `buildContext` 取最近 8 条非排队消息，每条文本截 2,000 字，其余步骤/附件字段不进入模型文本。
- 源码不进入聊天上下文；模型必须通过 `list_files` / `read_file` / `search_code` 获取。全栈预览中的 Hono API 与 D1 也与 Agent 上下文隔离。
- 工程提示词来自 `project-tools.ts`：要求先理解业务、在需要时 `ask_user`、在 `frontend` / `fullstack` 间自动选择模板、通过工程工具改文件、不请求外部网络、不输出源码或 HTML。
- 所有运行都进入工程 `projectTurn`；`RunInput` 只有 `projectId`、`text`、可选的 `images`。

## 3. 一次 run 的流程

`runAgent`（`apps/studio/src/agent/runner.ts`）：

1. 用模块级 `running` Set 防止同一个项目并发运行；读取模型配置，缺少配置且没有测试注入的 adapter 时返回 `NO_MODEL`。
2. 读取历史消息，构建上下文；追加 user 消息（先落库）。
3. 创建 Provider，并包一层保留原始流错误，供错误映射。
4. `projectTurn` 从当前快照和澄清状态创建本轮的工具、提示词与内存文件树。
5. 新建内存 Journal 与 `openSession`，把历史消息 seed 进去；设置系统提示词、工具、授权回调与限制。
6. 消费模型事件：文本增量、推理摘要、工具流式参数分别更新运行期 UI；工具执行完成后取 `run.result`。
7. 根据状态处理：取消、失败、停止、工程提交、澄清。

事件流使用 `useRunViewStore`（Zustand）保存；聊天与工具步骤最终写入 Dexie 的 `messages` 表。权威状态不在 Zustand。

## 4. 工具与授权

工程阶段注册 8 个工程工具：`ask_user`、`init_project`、`list_files`、`read_file`、`search_code`、`write_file`、`delete_file`、`edit_file`；同时注册用户配置的 MCP 工具。

授权规则（`runner.ts`）：

- `effect === "read"` 的工具直接允许。
- write 工具只有在名称属于本轮 `turn.tools` 时才允许；MCP 的 write 工具带 `mcp__` 前缀，不会取得授权。
- 所有工具结果都会进入 `PhaseTracker`，形成 UI 的步骤与耗时；`onToolDraftStart/Delta/Clear` 只用于显示流式参数。

工程工具的具体语义、文件权限与原子性见 [05](./05-工程生成.md)。

## 5. 限制与停止

工程运行的限制：

| 限制 | 值 |
| --- | ---: |
| 模型步骤 `maxModelCalls` | 240 |
| 工具调用 `maxToolCalls` | 640 |
| 总尝试 `maxTotalAttempts` | 360 |
| 辅助调用 `maxAuxiliaryCalls` | 32 |

其他运行限制：

- 单次请求模型输出预算：默认 393,216 token；非 DeepSeek 的 Anthropic 为 64,000 token。
- 单次模型请求超时 30 分钟；整套运行最长 1 小时。
- `agent-loop` 默认：单步最多尝试 3 次、工具超时 10 秒、工具并发 1、模型输出 token 未写时 4,096。
- `ResponseAccumulator` 自身还限制：单次回复最多 100 个工具调用、文本 1 MiB、单工具参数 256 KiB。
- Studio 的 `context` 设为 `false`，不启用自动压缩；`maxCostUsd` 没有设置，费用预算限制不生效。

`runAgent` 对 `status === "stopped"` 的 reason 全部映射为 `MessageError`，写入 assistant 消息并在聊天中显示错误卡：

| reason | code | 提示含义 |
| --- | --- | --- |
| `output_limit` | `OUTPUT_LIMIT` | 模型本次输出达到长度上限，内容被截断 |
| `content_filter` | `CONTENT_FILTERED` | 模型输出被安全策略过滤 |
| `model_request_timeout` / `time_limit` | `TIMEOUT` | 单次请求超时 / 本轮超过最长运行时间 |
| `tool_limit` | `TOOL_LIMIT` | 工具调用次数达到本轮上限 |
| `step_limit` | `STEP_LIMIT` | 模型步骤达到本轮上限 |
| `attempt_limit` | `ATTEMPT_LIMIT` | 模型请求尝试次数达到本轮上限 |
| `context_limit` | `CONTEXT_LIMIT` | 上下文无法继续 |
| `budget_limit` / `budget_unverifiable` | 同名大写 | 费用预算相关限制 |
| `recovery_required` | `RECOVERY_REQUIRED` | 有工具调用结果无法确认 |
| 其他 | `RUN_STOPPED` | 未识别的停止原因，带上原始 reason |

这些停止都会返回 `ok: false`、不提交新的工程快照。错误卡包含 error code、消息、hint、“再试一次”。正常结束包括 `model_stop`（模型返回无工具的文本）、`ask_user` 的等待回答，以及用户主动停止（`cancelled`）。

## 6. 失败与提交

- 任一工程工具失败会设置本轮 `failure`，后续工具调用直接返回同一错误；本轮不提交任何源码。
- 达到 step/tool/attempt 等上限也在进入提交前返回错误。
- 工程成功时：只有 `dirty` 为真、模板已设置且没有失败才会 `appendMessage` 后调用 `commitProjectSnapshot`。`commitProjectSnapshot` 的并发拒绝等异常会被 `run-controller` 捕获为 `RUN_FAILED`。
- 用户取消时写“已停止”，不发错误卡；已提交版本保留。

## 7. 用量

`usageStore` 按本地日期与 `kind`（`llm` / `tool`）累计：模型调用数、输入/输出 token、工具调用数。未知 token 不估算，记 0。工具调用在每轮结束时累计，模型调用在成功或失败分支记录。
