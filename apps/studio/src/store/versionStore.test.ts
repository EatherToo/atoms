import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "./dexie";
import { createProject, getProject } from "./projectStore";
import type { VersionMeta } from "./types";
import { commitVersion, listVersions, restoreVersion, undoVersion } from "./versionStore";

const meta = (overrides: Partial<VersionMeta> = {}): VersionMeta => ({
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
  ...overrides,
});

beforeEach(async () => {
  await db.projects.clear();
  await db.messages.clear();
  await db.versions.clear();
  await db.usage.clear();
});

describe("commitVersion", () => {
  it("numbers versions from 1 and advances draftVersion", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });

    const first = await commitVersion({
      projectId: project.id,
      html: "<html>v1</html>",
      label: "首次生成",
      source: "generate",
      meta: meta(),
    });
    const second = await commitVersion({
      projectId: project.id,
      html: "<html>v2</html>",
      label: "对话修改",
      source: "chat",
      meta: meta({ path: "patch" }),
    });

    expect(first.n).toBe(1);
    expect(first.id).toBe(`${project.id}:1`);
    expect(second.n).toBe(2);
    expect((await getProject(project.id))?.draftVersion).toBe(2);
  });

  it("records the artifact on the associated assistant message", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    await db.messages.put({
      id: "m1",
      projectId: project.id,
      role: "assistant",
      text: "done",
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    await commitVersion({
      projectId: project.id,
      html: "<html>hello</html>",
      label: "首次生成",
      source: "generate",
      meta: meta(),
      messageId: "m1",
    });

    const message = await db.messages.get("m1");
    expect(message?.artifact).toEqual({
      versionN: 1,
      bytes: new TextEncoder().encode("<html>hello</html>").length,
      label: "首次生成",
    });
  });

  it("accumulates llm usage for the day", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });

    await commitVersion({
      projectId: project.id,
      html: "<html></html>",
      label: "首次生成",
      source: "generate",
      meta: meta(),
      usage: { calls: 1, promptTokens: 100, completionTokens: 20 },
    });
    await commitVersion({
      projectId: project.id,
      html: "<html></html>",
      label: "对话修改",
      source: "chat",
      meta: meta(),
      usage: { calls: 1, promptTokens: 50, completionTokens: 10 },
    });

    const usage = await db.usage.toArray();
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ kind: "llm", calls: 2, promptTokens: 150, completionTokens: 30 });
  });

  it("rejects a commit for an unknown project", async () => {
    await expect(
      commitVersion({
        projectId: "missing",
        html: "<html></html>",
        label: "x",
        source: "generate",
        meta: meta(),
      }),
    ).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });

  it("keeps at most 20 versions, preserving the draft and the published one", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    for (let n = 1; n <= 3; n += 1) {
      await commitVersion({
        projectId: project.id,
        html: `<html>v${n}</html>`,
        label: `v${n}`,
        source: "generate",
        meta: meta(),
      });
    }
    // v2 已发布：裁剪时必须保留
    await db.projects.update(project.id, { publishedSlug: "s", publishedVersion: 2 });

    for (let n = 4; n <= 25; n += 1) {
      await commitVersion({
        projectId: project.id,
        html: `<html>v${n}</html>`,
        label: `v${n}`,
        source: "chat",
        meta: meta(),
      });
    }

    const versions = await db.versions.where("projectId").equals(project.id).toArray();
    const numbers = versions.map((version) => version.n).sort((a, b) => a - b);
    expect(versions).toHaveLength(20);
    expect(numbers).toContain(2);
    expect(numbers).toContain(25);
    // 被裁掉的是最旧的、且既非草稿也非已发布的版本
    expect(numbers).not.toContain(1);
    expect(numbers).not.toContain(3);
  });
});

describe("listVersions", () => {
  it("returns the newest versions first", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    for (let n = 1; n <= 3; n += 1) {
      await commitVersion({
        projectId: project.id,
        html: `<html>v${n}</html>`,
        label: `v${n}`,
        source: "generate",
        meta: meta(),
      });
    }

    expect((await listVersions(project.id)).map((version) => version.n)).toEqual([3, 2, 1]);
  });

  it("limits the result when asked", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    for (let n = 1; n <= 12; n += 1) {
      await commitVersion({
        projectId: project.id,
        html: `<html>v${n}</html>`,
        label: `v${n}`,
        source: "generate",
        meta: meta(),
      });
    }

    expect((await listVersions(project.id, 10)).map((version) => version.n)).toEqual([
      12, 11, 10, 9, 8, 7, 6, 5, 4, 3,
    ]);
  });
});

describe("restoreVersion", () => {
  it("creates a new version from the old html without deleting history", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    await commitVersion({
      projectId: project.id,
      html: "<html>v1</html>",
      label: "首次生成",
      source: "generate",
      meta: meta(),
    });
    await commitVersion({
      projectId: project.id,
      html: "<html>v2</html>",
      label: "对话修改",
      source: "chat",
      meta: meta(),
    });

    const restored = await restoreVersion(project.id, 1);

    expect(restored.n).toBe(3);
    expect(restored.source).toBe("restore");
    expect(restored.label).toBe("恢复到 v1");
    expect(restored.html).toBe("<html>v1</html>");
    expect(await db.versions.where("projectId").equals(project.id).count()).toBe(3);
    expect((await getProject(project.id))?.draftVersion).toBe(3);
  });

  it("rejects an unknown version number", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    await expect(restoreVersion(project.id, 7)).rejects.toMatchObject({ code: "VERSION_NOT_FOUND" });
  });
});

describe("undoVersion", () => {
  it("steps back to the previous version as a new version", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    await commitVersion({
      projectId: project.id,
      html: "<html>v1</html>",
      label: "首次生成",
      source: "generate",
      meta: meta(),
    });
    await commitVersion({
      projectId: project.id,
      html: "<html>v2</html>",
      label: "对话修改",
      source: "chat",
      meta: meta(),
    });

    const undone = await undoVersion(project.id);

    expect(undone.n).toBe(3);
    expect(undone.source).toBe("restore");
    expect(undone.label).toBe("撤销回 v1");
    expect(undone.html).toBe("<html>v1</html>");
  });

  it("walks back monotonically through the history", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    for (const html of ["<html>v1</html>", "<html>v2</html>", "<html>v3</html>"]) {
      await commitVersion({
        projectId: project.id,
        html,
        label: "生成",
        source: "generate",
        meta: meta(),
      });
    }

    const first = await undoVersion(project.id);
    const second = await undoVersion(project.id);

    expect(first.html).toBe("<html>v2</html>");
    expect(second.html).toBe("<html>v1</html>");
  });

  it("stops at the earliest available version", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    await commitVersion({
      projectId: project.id,
      html: "<html>v1</html>",
      label: "首次生成",
      source: "generate",
      meta: meta(),
    });
    await commitVersion({
      projectId: project.id,
      html: "<html>v2</html>",
      label: "对话修改",
      source: "chat",
      meta: meta(),
    });

    await undoVersion(project.id);

    await expect(undoVersion(project.id)).rejects.toMatchObject({ code: "NOTHING_TO_UNDO" });
  });

  it("restarts from the newest version after a fresh edit", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    await commitVersion({
      projectId: project.id,
      html: "<html>v1</html>",
      label: "首次生成",
      source: "generate",
      meta: meta(),
    });
    await commitVersion({
      projectId: project.id,
      html: "<html>v2</html>",
      label: "对话修改",
      source: "chat",
      meta: meta(),
    });
    await undoVersion(project.id);

    await commitVersion({
      projectId: project.id,
      html: "<html>v4</html>",
      label: "对话修改",
      source: "chat",
      meta: meta(),
    });
    const undone = await undoVersion(project.id);

    expect(undone.html).toBe("<html>v1</html>");
    expect(undone.label).toBe("撤销回 v3");
  });

  it("rejects when there is no earlier version", async () => {
    const project = await createProject({ name: "p", accent: "#000000" });
    await commitVersion({
      projectId: project.id,
      html: "<html>v1</html>",
      label: "首次生成",
      source: "generate",
      meta: meta(),
    });

    await expect(undoVersion(project.id)).rejects.toMatchObject({ code: "NOTHING_TO_UNDO" });
  });
});
