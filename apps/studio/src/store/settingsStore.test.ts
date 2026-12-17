import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "./dexie";
import {
  clearModelConfig,
  ensureWorkspace,
  readModelConfig,
  readPublishKey,
  readSetting,
  writeModelConfig,
  writePublishKey,
  writeSetting,
} from "./settingsStore";
import type { ModelSetting } from "./types";

const model: ModelSetting = {
  connectorId: "model.openai-compatible",
  protocol: "openai-chat",
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-secret-value-1234",
  model: "gpt-4o-mini",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

beforeEach(async () => {
  await db.settings.clear();
});

describe("readSetting / writeSetting", () => {
  it("round-trips a value", async () => {
    await writeSetting("ui", { sidebarCollapsed: true, chatWidth: 360, deviceMode: "mobile", connectorsDismissed: false });
    expect(await readSetting("ui")).toMatchObject({ sidebarCollapsed: true, deviceMode: "mobile" });
  });

  it("returns undefined for an unset key", async () => {
    expect(await readSetting("publishKey")).toBeUndefined();
  });
});

describe("model config", () => {
  it("stores the api key locally", async () => {
    await writeModelConfig(model);
    expect((await readModelConfig())?.apiKey).toBe("sk-secret-value-1234");
  });

  it("marks the config verified without touching the key", async () => {
    await writeModelConfig(model);
    await writeModelConfig({ ...model, verified: true });
    expect(await readModelConfig()).toMatchObject({ verified: true, apiKey: "sk-secret-value-1234" });
  });

  it("clears the config", async () => {
    await writeModelConfig(model);
    await clearModelConfig();
    expect(await readModelConfig()).toBeUndefined();
  });
});

describe("publish key", () => {
  it("round-trips the publish key", async () => {
    await writePublishKey("pk-1234567890");
    expect(await readPublishKey()).toBe("pk-1234567890");
  });
});

describe("ensureWorkspace", () => {
  it("creates a workspace once and reuses it afterwards", async () => {
    const first = await ensureWorkspace();
    const second = await ensureWorkspace();

    expect(first.id).toBeTruthy();
    expect(second).toEqual(first);
  });
});
