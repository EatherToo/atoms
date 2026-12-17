import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { createScriptedModel, textResponse, toolResponse } from "@atoms/agent-loop/testing";
import type { ModelAdapter } from "@atoms/agent-loop";
import { db } from "../store/dexie";
import { appendMessage, listMessages } from "../store/messageStore";
import { createProject, getProject } from "../store/projectStore";
import { readUsage } from "../store/usageStore";
import { writeModelConfig } from "../store/settingsStore";
import type { ModelSetting, Step, VersionMeta } from "../store/types";
import { getDraftVersion } from "../store/versionStore";
import { runAgent } from "./runner";
import type { ArtifactProcessor } from "./runner";

const model: ModelSetting = {
  connectorId: "model.openai-compatible",
  protocol: "openai-chat",
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-test-key-value",
  model: "test-model",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const meta: VersionMeta = {
  title: "演示",
  pages: [],
  accent: "#6C5CE7",
  bytes: 12,
  lines: 1,
  fidCount: 0,
  collections: [],
  warnings: [],
  generatedAt: "2026-01-01T00:00:00.000Z",
  path: "generate",
};

/** 产物管线（模块 05）的替身：04 只负责编排，不做提取与校验。 */
const artifact: ArtifactProcessor = async ({ text, mode }) => {
  if (mode === "plan") return { ok: true, kind: "none" };
  if (!text.includes("<!doctype html>")) {
    return { ok: false, error: { code: "NO_ARTIFACT", message: "输出里没有完整的 HTML 代码块" } };
  }
  return { ok: true, kind: "html", html: text.slice(text.indexOf("<!doctype html>")), meta, label: "首次生成", source: "generate" };
};

const fullHtml = "```html\n<!doctype html><html><body>hi</body></html>\n```";

let projectId: string;

async function seed(configured = true) {
  projectId = (await createProject({ name: "p", accent: "#000000" })).id;
  if (configured) await writeModelConfig(model);
}

beforeEach(async () => {
  await db.projects.clear();
  await db.messages.clear();
  await db.versions.clear();
  await db.settings.clear();
  await db.usage.clear();
});

describe("runAgent · model configuration", () => {
  it("reports NO_MODEL when nothing is configured", async () => {
    await seed(false);

    const result = await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { artifact });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("NO_MODEL");
  });

  it("does not persist a user message when the model is missing", async () => {
    await seed(false);

    await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { artifact });

    expect(await listMessages(projectId)).toHaveLength(0);
  });
});

describe("runAgent · build", () => {
  it("streams deltas, records steps and commits a version", async () => {
    await seed();
    const adapter = createScriptedModel([textResponse(`好的\n${fullHtml}`)]);
    const deltas: string[] = [];
    const phases: string[] = [];

    const result = await runAgent(
      { projectId, text: "做一个预约页", mode: "build" },
      {
        adapter,
        artifact,
        onDelta: (delta) => deltas.push(delta),
        onSteps: (current) => phases.push(...current.filter((step) => step.kind === "phase").map((step) => step.phase ?? "")),
      },
    );

    expect(result.ok).toBe(true);
    expect(result.versionN).toBe(1);
    expect(deltas.join("")).toContain("<!doctype html>");
    expect(phases).toContain("verify");
    expect((await getDraftVersion(projectId))?.html).toContain("<!doctype html>");
  });

  it("forwards user images to the model and persists them on the user message", async () => {
    await seed();
    const image = {
      id: "img-1",
      mime: "image/png",
      dataUrl:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    };
    const adapter = createScriptedModel([textResponse(`照图修改\n${fullHtml}`)]);
    const result = await runAgent(
      { projectId, text: "照这张图修改", mode: "build", images: [image] },
      { adapter, artifact },
    );
    expect(result.ok).toBe(true);
    const user = (await listMessages(projectId)).find((message) => message.role === "user");
    expect(user?.images).toEqual([image]);
    const request = adapter.requests[0]!;
    expect(JSON.stringify(request.messages)).toContain('"type":"image"');
    expect(JSON.stringify(request.messages)).toContain("image/png");
  });

  it("streams tool call names and argument deltas before the tool starts executing", async () => {
    await seed();
    const adapter = createScriptedModel([
      [
        { type: "tool.start", id: "call-1", name: "venue_search" },
        { type: "tool.delta", id: "call-1", delta: '{"city":' },
        { type: "tool.delta", id: "call-1", delta: '"上海"}' },
        { type: "usage", usage: { inputTokens: 10, outputTokens: 2 } },
        { type: "finish", reason: "tool_calls" },
      ],
      textResponse(fullHtml),
    ]);
    const started: string[] = [];
    let args = "";
    let cleared = 0;
    const result = await runAgent(
      { projectId, text: "做一个预约页", mode: "build" },
      {
        adapter,
        artifact,
        tools: [
          {
            name: "venue_search",
            description: "search venues",
            inputSchema: { type: "object", properties: { city: { type: "string" } } },
            execution: "parallel",
            effect: "read",
            async execute() {
              return { outcome: "succeeded", content: '{"venues":[]}' };
            },
          },
        ],
        onToolDraftStart: (id, name) => started.push(`${id}:${name}`),
        onToolDraftDelta: (_id, delta) => {
          args += delta;
        },
        onToolDraftClear: () => {
          cleared += 1;
        },
      },
    );
    expect(result.ok).toBe(true);
    expect(started).toEqual(["call-1:venue_search"]);
    expect(args).toBe('{"city":"上海"}');
    expect(cleared).toBeGreaterThan(0);
  });

  it("streams reasoning summaries to the live hook before the answer text", async () => {
    await seed();
    const adapter = createScriptedModel([
      [
        { type: "reasoning.summary", id: "r", delta: "先想" },
        { type: "reasoning.summary", id: "r", delta: "再想" },
        ...textResponse(fullHtml),
      ],
    ]);
    const seen: string[] = [];
    const result = await runAgent(
      { projectId, text: "做一个预约页", mode: "build" },
      { adapter, artifact, onReasoning: (delta) => seen.push(delta) },
    );
    expect(result.ok).toBe(true);
    expect(seen.join("")).toBe("先想再想");
  });

  it("persists the final completed verify step on the committed assistant message", async () => {
    await seed();
    const adapter = createScriptedModel([textResponse(`说明\n${fullHtml}`)]);
    await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter, artifact });
    const assistant = (await listMessages(projectId)).at(-1);
    expect(assistant?.artifact?.versionN).toBe(1);
    const verify = assistant?.steps?.find((step) => step.phase === "verify");
    expect(verify?.status).toBe("done");
    expect(assistant?.steps?.some((step) => step.status === "running")).toBe(false);
  });

  it("stores the user message and the assistant reply with its artifact", async () => {
    await seed();
    const adapter = createScriptedModel([textResponse(`说明\n${fullHtml}`)]);

    await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter, artifact });

    const messages = await listMessages(projectId);
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(messages[0]?.text).toBe("做一个预约页");
    expect(messages[1]?.artifact?.versionN).toBe(1);
  });

  it("counts one llm call with the provider usage", async () => {
    await seed();
    const adapter = createScriptedModel([textResponse(fullHtml, { inputTokens: 120, outputTokens: 40 })]);

    await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter, artifact });

    expect(await readUsage("llm")).toMatchObject({ calls: 1, promptTokens: 120, completionTokens: 40 });
  });

  it("sends the system prompt and the user text to the model", async () => {
    await seed();
    const adapter = createScriptedModel([textResponse(fullHtml)]);

    await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter, artifact });

    const request = adapter.requests[0];
    expect(request?.messages[0]?.role).toBe("system");
    expect(String(request?.messages[0]?.content)).toContain("48KB");
    expect(JSON.stringify(request?.messages)).toContain("做一个预约页");
  });

  it("includes the current app html on a modification turn", async () => {
    await seed();
    const first = createScriptedModel([textResponse(fullHtml)]);
    await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter: first, artifact });

    const second = createScriptedModel([textResponse(fullHtml)]);
    await runAgent({ projectId, text: "把按钮改成蓝色", mode: "build" }, { adapter: second, artifact });

    expect(JSON.stringify(second.requests[0]?.messages)).toContain("<current_app>");
    expect(String(second.requests[0]?.messages[0]?.content)).toContain("<atoms-patch>");
  });

  it("passes the previous turns to the model as history", async () => {
    await seed();
    await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter: createScriptedModel([textResponse(fullHtml)]), artifact });

    const second = createScriptedModel([textResponse(fullHtml)]);
    await runAgent({ projectId, text: "再改一下", mode: "build" }, { adapter: second, artifact });

    expect(JSON.stringify(second.requests[0]?.messages)).toContain("做一个预约页");
  });
});

describe("runAgent · plan", () => {
  it("succeeds without producing a version", async () => {
    await seed();
    const adapter = createScriptedModel([textResponse("方案：三个区块")]);

    const result = await runAgent({ projectId, text: "先规划", mode: "plan" }, { adapter, artifact });

    expect(result.ok).toBe(true);
    expect(result.versionN).toBeUndefined();
    expect(await getDraftVersion(projectId)).toBeUndefined();
    expect((await getProject(projectId))?.draftVersion).toBe(0);
  });
});

describe("runAgent · failure", () => {
  it("records a readable error card and keeps the previous version", async () => {
    await seed();
    await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter: createScriptedModel([textResponse(fullHtml)]), artifact });

    const failing: ModelAdapter = {
      id: "failing",
      async *stream() {
        throw Object.assign(new Error("Model API HTTP 401"), { name: "SDKError", code: "HTTP_401" });
      },
    };
    const result = await runAgent({ projectId, text: "再改一下", mode: "build" }, { adapter: failing, artifact });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("AUTH");
    const messages = await listMessages(projectId);
    expect(messages.at(-1)?.error?.code).toBe("AUTH");
    expect((await getDraftVersion(projectId))?.n).toBe(1);
  });

  it("counts a failed call in the usage pill", async () => {
    await seed();
    const failing: ModelAdapter = {
      id: "failing",
      async *stream() {
        throw Object.assign(new Error("boom"), { name: "SDKError", code: "HTTP_500" });
      },
    };

    await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter: failing, artifact });

    expect((await readUsage("llm"))?.calls).toBe(1);
  });

  it("surfaces an artifact pipeline failure without committing a version", async () => {
    await seed();
    const adapter = createScriptedModel([textResponse("我只回答文字"), textResponse("仍然没有代码块")]);

    const result = await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter, artifact });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("NO_ARTIFACT");
    expect((await getProject(projectId))?.draftVersion).toBe(0);
    expect((await listMessages(projectId)).at(-1)?.error?.code).toBe("NO_ARTIFACT");
  });

  it("retries an artifact failure once and commits the retried output", async () => {
    await seed();
    const adapter = createScriptedModel([textResponse("我只回答文字"), textResponse(fullHtml)]);

    const result = await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter, artifact });

    expect(result.ok).toBe(true);
    expect(adapter.requests).toHaveLength(2);
    expect(JSON.stringify(adapter.requests[1]?.messages)).toContain("未通过校验");
    expect((await getDraftVersion(projectId))?.n).toBe(1);
    expect((await readUsage("llm"))?.calls).toBe(2);
  });

  it("requests a large output budget so a full HTML app is not cut off at 4K tokens", async () => {
    await seed();
    const adapter = createScriptedModel([textResponse(fullHtml)]);
    await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter, artifact });
    expect(adapter.requests[0]?.maxOutputTokens).toBe(393216);

    await writeModelConfig({ ...model, protocol: "anthropic" });
    const anthropicAdapter = createScriptedModel([textResponse(fullHtml)]);
    await runAgent({ projectId, text: "再做一个", mode: "build" }, { adapter: anthropicAdapter, artifact });
    expect(anthropicAdapter.requests[0]?.maxOutputTokens).toBe(64000);

    await writeModelConfig({ ...model, protocol: "anthropic", model: "deepseek-flash" });
    const deepseekAnthropicAdapter = createScriptedModel([textResponse(fullHtml)]);
    await runAgent({ projectId, text: "再做一个", mode: "build" }, { adapter: deepseekAnthropicAdapter, artifact });
    expect(deepseekAnthropicAdapter.requests[0]?.maxOutputTokens).toBe(393216);
  });

  it("reports output_limit as a clear error instead of an empty-artifact retry", async () => {
    await seed();
    const adapter = createScriptedModel([
      [
        { type: "text", delta: "```html\n<!doctype html><html><body>被截断" },
        { type: "finish", reason: "length" },
      ],
    ]);

    const result = await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter, artifact });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("OUTPUT_LIMIT");
    expect(result.error?.message).toContain("长度上限");
    expect(adapter.requests).toHaveLength(1);
    expect((await getDraftVersion(projectId))).toBeUndefined();
    expect((await listMessages(projectId)).at(-1)?.error?.code).toBe("OUTPUT_LIMIT");
  });
});

describe("runAgent · abort", () => {
  it("stops the run and keeps the already committed version", async () => {
    await seed();
    await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter: createScriptedModel([textResponse(fullHtml)]), artifact });

    const controller = new AbortController();
    const slow: ModelAdapter = {
      id: "slow",
      async *stream(_request, signal) {
        yield { type: "text", delta: "生成中" };
        controller.abort();
        signal.throwIfAborted();
      },
    };

    const result = await runAgent(
      { projectId, text: "再改一下", mode: "build" },
      { adapter: slow, artifact, signal: controller.signal },
    );

    expect(result.aborted).toBe(true);
    expect((await getDraftVersion(projectId))?.n).toBe(1);
    expect((await listMessages(projectId)).at(-1)?.text).toContain("已停止");
  });
});

describe("runAgent · tools", () => {
  it("shows a tool step as running while its execute function is still in flight", async () => {
    await seed();
    const adapter = createScriptedModel([toolResponse("venue_search", { city: "上海" }), textResponse(fullHtml)]);
    let latest: Step[] = [];
    let statusInsideExecute: string | undefined;
    const result = await runAgent(
      { projectId, text: "做一个预约页", mode: "build" },
      {
        adapter,
        artifact,
        tools: [
          {
            name: "venue_search",
            description: "search venues",
            inputSchema: { type: "object", properties: { city: { type: "string" } } },
            execution: "parallel",
            effect: "read",
            async execute() {
              statusInsideExecute = latest.find((step) => step.kind === "tool")?.status;
              await Promise.resolve();
              return { outcome: "succeeded", content: '{"venues":[]}' };
            },
          },
        ],
        onSteps: (steps) => {
          latest = steps;
        },
      },
    );
    expect(result.ok).toBe(true);
    expect(statusInsideExecute).toBe("running");
    const tools = latest.filter((step) => step.kind === "tool");
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ toolName: "venue_search", status: "done" });
    expect(tools[0]?.resultPreview).toContain("venues");
  });

  it("records a tool step and continues the run", async () => {
    await seed();
    const adapter = createScriptedModel([toolResponse("venue_search", { city: "上海" }), textResponse(fullHtml)]);
    const toolNames: string[] = [];

    const result = await runAgent(
      { projectId, text: "做一个预约页", mode: "build" },
      {
        adapter,
        artifact,
        tools: [
          {
            name: "venue_search",
            description: "search venues",
            inputSchema: { type: "object", properties: { city: { type: "string" } } },
            execution: "parallel",
            effect: "read",
            async execute() {
              return { outcome: "succeeded", content: '{"venues":[]}' };
            },
          },
        ],
        onSteps: (current) => toolNames.push(...current.filter((step) => step.kind === "tool").map((step) => step.toolName ?? "")),
      },
    );

    expect(result.ok).toBe(true);
    expect(toolNames).toContain("venue_search");
    expect((await readUsage("tool"))?.toolCalls).toBe(1);
  });
});

describe("runAgent · queue", () => {
  it("refuses a concurrent run for the same project", async () => {
    await seed();
    const adapter = createScriptedModel([textResponse(fullHtml)]);

    const first = runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter, artifact });
    const second = await runAgent({ projectId, text: "同时再发一条", mode: "build" }, { adapter, artifact });

    expect(second.ok).toBe(false);
    expect(second.error?.code).toBe("BUSY");
    await first;
  });

  it("ignores queued messages when assembling history", async () => {
    await seed();
    await appendMessage({ projectId, role: "user", text: "排队中的消息", queued: true });
    const adapter = createScriptedModel([textResponse(fullHtml)]);

    await runAgent({ projectId, text: "做一个预约页", mode: "build" }, { adapter, artifact });

    expect(JSON.stringify(adapter.requests[0]?.messages)).not.toContain("排队中的消息");
  });
});
