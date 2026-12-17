import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "./dexie";
import { exportProject, importProject, ProjectImportConflictError } from "./exportImport";
import { appendMessage } from "./messageStore";
import { createProject, getProject, recordPublished } from "./projectStore";
import { writeModelConfig, writePublishKey, writeMcpServers } from "./settingsStore";
import type { ProjectExport, VersionMeta } from "./types";
import { commitVersion } from "./versionStore";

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

async function seedProject(name = "导出项目") {
  const project = await createProject({ name, accent: "#000000" });
  await appendMessage({ projectId: project.id, role: "user", text: "做一个预约页" });
  await commitVersion({
    projectId: project.id,
    html: "<html>v1</html>",
    label: "首次生成",
    source: "generate",
    meta,
  });
  await db.appData.put({
    projectId: project.id,
    collection: "bookings",
    id: "r1",
    data: '{"name":"张三"}',
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  return project;
}

beforeEach(async () => {
  await db.projects.clear();
  await db.messages.clear();
  await db.versions.clear();
  await db.appData.clear();
  await db.settings.clear();
});

describe("exportProject", () => {
  it("packs the project with its versions, messages and preview data", async () => {
    const project = await seedProject();

    const exported = await exportProject(project.id);

    expect(exported.format).toBe("atoms-project");
    expect(exported.version).toBe(1);
    expect(exported.project.id).toBe(project.id);
    expect(exported.versions.map((version) => version.n)).toEqual([1]);
    expect(exported.messages).toHaveLength(1);
    expect(exported.appData).toHaveLength(1);
  });

  it("keeps the ownerToken so the online app stays controllable", async () => {
    const project = await seedProject();
    await recordPublished(project.id, { slug: "market", version: 1, ownerToken: "owner-token-value" });

    const exported = await exportProject(project.id);

    expect(exported.project.ownerToken).toBe("owner-token-value");
    expect(exported.project.publishedSlug).toBe("market");
  });

  it("never leaks any secret other than project.ownerToken", async () => {
    const project = await seedProject();
    await recordPublished(project.id, { slug: "market", version: 1, ownerToken: "owner-token-value" });
    await writeModelConfig({
      connectorId: "model.openai-compatible",
      protocol: "openai-chat",
      baseUrl: "https://api.example.com",
      apiKey: "sk-super-secret-key",
      model: "gpt-4o-mini",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await writePublishKey("publish-key-secret");
    await writeMcpServers([
      { id: "s1", name: "demo", url: "https://mcp.example.com", headers: { Authorization: "Bearer tok" }, enabled: true },
    ]);

    const serialized = JSON.stringify(await exportProject(project.id));

    expect(serialized).not.toContain("sk-super-secret-key");
    expect(serialized).not.toContain("publish-key-secret");
    expect(serialized).not.toContain("Bearer tok");
    expect(serialized).not.toContain("apiKey");
    expect(serialized).not.toContain("publishKey");
    expect(serialized.match(/ownerToken/g)).toHaveLength(1);
  });

  it("rejects an unknown project", async () => {
    await expect(exportProject("missing")).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });
});

describe("importProject", () => {
  it("restores a project into an empty database", async () => {
    const project = await seedProject();
    const exported = await exportProject(project.id);
    await db.projects.clear();
    await db.messages.clear();
    await db.versions.clear();
    await db.appData.clear();

    const imported = await importProject(exported);

    expect(imported.id).toBe(project.id);
    expect(await db.versions.where("projectId").equals(project.id).count()).toBe(1);
    expect(await db.messages.where("projectId").equals(project.id).count()).toBe(1);
    expect(await db.appData.where("[projectId+collection]").equals([project.id, "bookings"]).count()).toBe(1);
  });

  it("keeps the ownerToken and slug so the online app can still be updated", async () => {
    const project = await seedProject();
    await recordPublished(project.id, { slug: "market", version: 1, ownerToken: "owner-token-value" });
    const exported = await exportProject(project.id);
    await db.projects.clear();

    const imported = await importProject(exported);

    expect(imported.ownerToken).toBe("owner-token-value");
    expect(imported.publishedSlug).toBe("market");
  });

  it("imports as a copy with a new id when the id already exists", async () => {
    const project = await seedProject();
    await recordPublished(project.id, { slug: "market", version: 1, ownerToken: "owner-token-value" });
    const exported = await exportProject(project.id);

    const copy = await importProject(exported);

    expect(copy.id).not.toBe(project.id);
    expect(copy.name).toBe(project.name);
    expect(copy.ownerToken).toBe("owner-token-value");
    expect(copy.publishedSlug).toBe("market");
    expect(copy.draftVersion).toBe(1);
    expect(await db.versions.where("projectId").equals(copy.id).count()).toBe(1);
    expect(await db.messages.where("projectId").equals(copy.id).count()).toBe(1);
    expect(await db.appData.where("[projectId+collection]").equals([copy.id, "bookings"]).count()).toBe(1);
    // 原项目不受影响
    expect(await getProject(project.id)).toBeTruthy();
  });

  it("reports a conflict when another local project owns the slug with a different token", async () => {
    const project = await seedProject();
    await recordPublished(project.id, { slug: "market", version: 1, ownerToken: "owner-token-value" });
    const exported = await exportProject(project.id);
    const other = await createProject({ name: "本地同名", accent: "#000000" });
    await recordPublished(other.id, { slug: "market", version: 1, ownerToken: "another-token" });

    await expect(importProject(exported)).rejects.toBeInstanceOf(ProjectImportConflictError);
  });

  it("imports as a copy without taking over the slug when the conflict is accepted", async () => {
    const project = await seedProject();
    await recordPublished(project.id, { slug: "market", version: 1, ownerToken: "owner-token-value" });
    const exported = await exportProject(project.id);
    const other = await createProject({ name: "本地同名", accent: "#000000" });
    await recordPublished(other.id, { slug: "market", version: 1, ownerToken: "another-token" });

    const copy = await importProject(exported, { onSlugConflict: "copy" });

    expect(copy.publishedSlug).toBeUndefined();
    expect(copy.ownerToken).toBeUndefined();
    expect((await getProject(other.id))?.publishedSlug).toBe("market");
  });

  it("rejects a payload with the wrong format", async () => {
    await expect(importProject({ format: "other", version: 1 } as unknown as ProjectExport)).rejects.toMatchObject({
      code: "IMPORT_INVALID",
    });
  });

  it("rejects an unsupported format version", async () => {
    const project = await seedProject();
    const exported = { ...(await exportProject(project.id)), version: 2 as unknown as 1 };
    await expect(importProject(exported)).rejects.toMatchObject({ code: "IMPORT_INVALID" });
  });

  it("rejects a payload without a project id", async () => {
    const project = await seedProject();
    const exported = await exportProject(project.id);
    await expect(
      importProject({ ...exported, project: { ...exported.project, id: "" } }),
    ).rejects.toMatchObject({ code: "IMPORT_INVALID" });
  });

  it("rejects a payload whose versions belong to another project", async () => {
    const project = await seedProject();
    const exported = await exportProject(project.id);
    const tampered = {
      ...exported,
      versions: exported.versions.map((version) => ({ ...version, projectId: "someone-else" })),
    };
    await expect(importProject(tampered)).rejects.toMatchObject({ code: "IMPORT_INVALID" });
  });
});
