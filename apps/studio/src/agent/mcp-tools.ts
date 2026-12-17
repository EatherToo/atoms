import type { AgentTool, JsonValue, ToolContext, ToolResult } from "@atoms/agent-loop";
import { errorMessage } from "@atoms/agent-loop";
import type { ToolDescriptor } from "@atoms/connector-spec";
import { toolRequiresConfirmation } from "@atoms/connector-spec";
import { McpClient } from "../features/connectors/mcp-client";
import type { McpToolCallResult } from "../features/connectors/mcp-client";

export const TOOL_RESULT_PREVIEW_CHARS = 200;

export interface McpAgentServer {
  id: string;
  name?: string;
  url: string;
  headers?: Record<string, string>;
  enabled?: boolean;
  tools?: readonly ToolDescriptor[];
}

export interface McpToolInvoker {
  callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpToolCallResult>;
}

export interface BuildMcpToolsOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Pre-built clients or test doubles keyed by server id. */
  clients?: Readonly<Record<string, McpToolInvoker>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeNamePart(value: string): string {
  return value.replace(/[^A-Za-z0-9]/g, "_");
}

export function mcpToolName(serverId: string, toolName: string): string {
  return `mcp__${sanitizeNamePart(serverId)}__${sanitizeNamePart(toolName)}`;
}

export function mcpContentText(result: McpToolCallResult): string {
  const parts: string[] = [];
  for (const block of result.content) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("\n");
}

export function mcpResultSummary(text: string, limit: number = TOOL_RESULT_PREVIEW_CHARS): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  const max = Math.max(0, limit);
  return collapsed.length > max ? collapsed.slice(0, max) : collapsed;
}

function normalizeInputSchema(schema: unknown): Record<string, unknown> {
  return isRecord(schema) ? schema : { type: "object", properties: {} };
}

function lazyInvoker(
  server: McpAgentServer,
  options: BuildMcpToolsOptions,
): () => Promise<McpToolInvoker> {
  const provided = options.clients?.[server.id];
  if (provided) return () => Promise.resolve(provided);

  let pending: Promise<McpToolInvoker> | undefined;
  return () => {
    if (pending === undefined) {
      const created = (async () => {
        const client = new McpClient({
          url: server.url,
          ...(server.headers === undefined ? {} : { headers: server.headers }),
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
          ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        });
        await client.connect();
        return client;
      })();
      pending = created;
      void created.catch(() => {
        if (pending === created) pending = undefined;
      });
    }
    return pending;
  };
}

export function buildMcpAgentTools(
  servers: readonly McpAgentServer[],
  options: BuildMcpToolsOptions = {},
): AgentTool[] {
  const tools: AgentTool[] = [];

  for (const server of servers) {
    if (server.enabled === false) continue;
    const descriptors = server.tools;
    if (!descriptors || descriptors.length === 0) continue;

    const getInvoker = lazyInvoker(server, options);
    const serverLabel = (server.name ?? "").trim() || server.id;

    for (const descriptor of descriptors) {
      const needsConfirmation = toolRequiresConfirmation(descriptor.name, descriptor.effect);
      const description =
        descriptor.description.trim() ||
        `${serverLabel} 提供的 MCP 工具 ${descriptor.name}`;

      tools.push({
        name: mcpToolName(server.id, descriptor.name),
        description,
        inputSchema: normalizeInputSchema(descriptor.inputSchema),
        effect: needsConfirmation ? "write" : "read",
        execution: needsConfirmation ? "exclusive" : "parallel",
        async execute(input: JsonValue, context: ToolContext): Promise<ToolResult> {
          if (context.signal.aborted) return { outcome: "cancelled", content: "已取消" };

          const args = isRecord(input) ? input : {};
          let result: McpToolCallResult;
          try {
            const invoker = await getInvoker();
            if (context.signal.aborted) return { outcome: "cancelled", content: "已取消" };
            result = await invoker.callTool(descriptor.name, args, context.signal);
          } catch (error) {
            if (context.signal.aborted) return { outcome: "cancelled", content: "已取消" };
            return {
              outcome: "failed",
              content: `MCP 工具 ${descriptor.name} 调用失败：${errorMessage(error)}`,
            };
          }

          const text = mcpContentText(result);
          if (result.isError === true) {
            return {
              outcome: "failed",
              content: text || `MCP 工具 ${descriptor.name} 返回错误`,
            };
          }

          let content = text;
          if (content === "") {
            content =
              result.structuredContent === undefined
                ? JSON.stringify(result)
                : JSON.stringify(result.structuredContent);
          }
          if (content === undefined || content === "") content = "（工具返回空结果）";

          return {
            outcome: "succeeded",
            content,
            data: { summary: mcpResultSummary(content) },
          };
        },
      });
    }
  }

  return tools;
}
