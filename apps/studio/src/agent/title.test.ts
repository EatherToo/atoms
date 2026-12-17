// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import type { ModelAdapter } from "@atoms/agent-loop";
import type { ModelSetting } from "../store/types";
import { db } from "../store/dexie";
import { appendMessage } from "../store/messageStore";
import { createProject, getProject } from "../store/projectStore";
import { writeModelConfig } from "../store/settingsStore";
import { titleFromPrompt } from "../lib/format";
import { autoNameProject, cleanGeneratedTitle, generateProjectName } from "./title";

const PROMPT = "做一个周末市集摊位预约页，能填姓名、手机号和摊位类型，并显示剩余名额";

const MODEL: ModelSetting = {
  connectorId: "model.openai-compatible",
  protocol: "openai-chat",
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-test",
  model: "test-model",
  updatedAt: "2026-01-01T00:00:00.000Z",
  verified: true,
};

function namingAdapter(name: string, requests: unknown[] = []): ModelAdapter {
  return {
    id: "naming-test",
    async *stream(request) {
      requests.push(request);
      yield { type: "text", delta: name };
      yield { type: "finish", reason: "stop" };
    },
  };
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  await writeModelConfig(MODEL);
});

describe("generateProjectName", () => {
  it("cleans model output down to a short plain name", () => {
    expect(cleanGeneratedTitle("「周末市集预约」")).toBe("周末市集预约");
    expect(cleanGeneratedTitle("项目名称：周末市集预约。\n说明文字")).toBe("周末市集预约");
    expect(cleanGeneratedTitle("   ")).toBeUndefined();
  });

  it("asks the model for a short name using the user prompt and page title", async () => {
    const requests: unknown[] = [];
    const name = await generateProjectName({
      config: MODEL,
      prompt: PROMPT,
      pageTitle: "周末市集 · 摊位预约",
      adapter: namingAdapter("周末市集预约", requests),
    });
    expect(name).toBe("周末市集预约");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ model: "test-model", purpose: "auxiliary" });
    expect(JSON.stringify(requests[0])).toContain("周末市集");
    expect(JSON.stringify(requests[0])).toContain("只输出");
  });
});

describe("autoNameProject", () => {
  it("replaces the untitled placeholder after the first generation", async () => {
    const project = await createProject({ name: "未命名应用", accent: "#6C5CE7" });
    await appendMessage({ projectId: project.id, role: "user", text: PROMPT });
    const requests: unknown[] = [];
    const name = await autoNameProject(project.id, { adapter: namingAdapter("周末市集预约", requests) });
    expect(name).toBe("周末市集预约");
    expect((await getProject(project.id))?.name).toBe("周末市集预约");
    expect(requests).toHaveLength(1);
  });

  it("repairs legacy projects whose name is the truncated first prompt", async () => {
    const project = await createProject({ name: titleFromPrompt(PROMPT), accent: "#6C5CE7" });
    await appendMessage({ projectId: project.id, role: "user", text: PROMPT });
    const name = await autoNameProject(project.id, { adapter: namingAdapter("周末市集预约") });
    expect(name).toBe("周末市集预约");
    expect((await getProject(project.id))?.name).toBe("周末市集预约");
  });

  it("never overwrites a name the user already chose", async () => {
    const project = await createProject({ name: "我的预约系统", accent: "#6C5CE7" });
    await appendMessage({ projectId: project.id, role: "user", text: PROMPT });
    const requests: unknown[] = [];
    const name = await autoNameProject(project.id, { adapter: namingAdapter("周末市集预约", requests) });
    expect(name).toBeUndefined();
    expect(requests).toHaveLength(0);
    expect((await getProject(project.id))?.name).toBe("我的预约系统");
  });
});
