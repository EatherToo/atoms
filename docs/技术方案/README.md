# Atoms 技术方案

本目录描述仓库当前的实现。系统只有一条工程生成链路：源码以 `sourceRevision` 快照保存，在 Vivari 中预览，在浏览器内构建后部署到 Pages、Worker 与 D1。旧 HTML 生成、Design、`atoms.db` 与旧发布接口已经删除。

## 阅读顺序

| 文档 | 内容 |
| --- | --- |
| [01 · 总览与依赖](./01-总览与依赖.md) | 系统架构、模块边界、依赖关系与全局约束 |
| [02 · 共享包](./02-共享包.md) | `agent-loop` 与 `connector-spec` |
| [03 · 本地状态与版本](./03-本地状态与版本.md) | Dexie、`sourceRevision`、快照与文件去重 |
| [04 · Agent 运行时](./04-Agent运行时.md) | 模型接入、上下文、工具、停止与用量 |
| [05 · 工程生成](./05-工程生成.md) | 双模板、项目工具、文件权限与提交 |
| [06 · 预览](./06-预览.md) | Vivari 宿主、来源隔离、构建阶段 |
| [07 · 构建与发布](./07-构建与发布.md) | 浏览器构建、预构建上传、Cloudflare 部署 |
| [08 · 工作台与连接器](./08-工作台与连接器.md) | 页面、工作区、Connectors、MCP |
| [09 · 测试与运行](./09-测试与运行.md) | 命令、测试、环境变量与已知限制 |

## 依赖分层

```text
@atoms/agent-loop ──┐
@atoms/connector-spec ┘──> apps/studio

workers/publish（独立）      workers/mcp-demo（独立）
templates/{frontend,fullstack}（独立 workspace，互不依赖）
runtimes/vivari-host（独立 workspace，依赖 @vivari/core 与 pnpm）
```

`apps/studio` 通过 HTTP 访问发布服务；工程源码快照通过 iframe 与 MessagePort 交给 Vivari 宿主。
