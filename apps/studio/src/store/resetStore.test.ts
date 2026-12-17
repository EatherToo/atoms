import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "./dexie";
import { appendMessage } from "./messageStore";
import { createProject } from "./projectStore";
import { clearLocalData, countLocalData } from "./resetStore";
import { writeModelConfig, writePublishKey } from "./settingsStore";
import { useUiStore } from "./uiStore";

beforeEach(async () => {
  await clearLocalData();
});

describe("countLocalData", () => {
  it("reports what would be deleted", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    await appendMessage({ projectId: project.id, role: "user", text: "hi" });
    await db.appData.put({
      projectId: project.id,
      collection: "bookings",
      id: "r1",
      data: "{}",
      createdAt: "",
      updatedAt: "",
    });

    expect(await countLocalData()).toEqual({ projects: 1, versions: 0, messages: 1, appData: 1 });
  });
});

describe("clearLocalData", () => {
  it("empties every table including secrets", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    await appendMessage({ projectId: project.id, role: "user", text: "hi" });
    await writeModelConfig({
      connectorId: "model.openai-compatible",
      protocol: "openai-chat",
      baseUrl: "https://api.example.com",
      apiKey: "sk-secret",
      model: "m",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await writePublishKey("pk-secret");

    await clearLocalData();

    expect(await db.projects.count()).toBe(0);
    expect(await db.messages.count()).toBe(0);
    expect(await db.settings.count()).toBe(0);
  });

  it("resets the in-memory ui state", async () => {
    useUiStore.getState().openModal("publish");
    useUiStore.getState().pushToast({ message: "x" });

    await clearLocalData();

    expect(useUiStore.getState().activeModal).toBe(null);
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  it("leaves the database usable afterwards", async () => {
    await clearLocalData();
    const project = await createProject({ name: "重建", accent: "#000000" });
    expect(await db.projects.get(project.id)).toBeTruthy();
  });
});
