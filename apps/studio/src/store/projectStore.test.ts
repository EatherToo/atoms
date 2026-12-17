import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "./dexie";
import { createProject, deleteProject, getProject, listProjects, renameProject } from "./projectStore";
import { publishButtonState, recordPublished, recordUnpublished } from "./projectStore";

beforeEach(async () => {
  await db.projects.clear();
  await db.messages.clear();
  await db.versions.clear();
  await db.appData.clear();
});

describe("createProject", () => {
  it("starts at draftVersion 0 with no publish state", async () => {
    const project = await createProject({ name: "市集预约", accent: "#6C5CE7" });

    expect(project.draftVersion).toBe(0);
    expect(project.publishedSlug).toBeUndefined();
    expect(project.ownerToken).toBeUndefined();
    expect(await getProject(project.id)).toEqual(project);
  });

  it("records templateId when created from a template", async () => {
    const project = await createProject({ name: "报名页", accent: "#111111", templateId: "signup" });
    expect(project.templateId).toBe("signup");
  });

  it("gives every project a distinct id", async () => {
    const [first, second] = await Promise.all([
      createProject({ name: "a", accent: "#000000" }),
      createProject({ name: "b", accent: "#000000" }),
    ]);
    expect(first!.id).not.toBe(second!.id);
  });
});

describe("listProjects", () => {
  it("returns the most recently updated project first", async () => {
    const older = await createProject({ name: "旧", accent: "#000000" });
    const newer = await createProject({ name: "新", accent: "#000000" });
    await renameProject(older.id, "旧·改名");

    const projects = await listProjects();
    expect(projects.map((project) => project.id)).toEqual([older.id, newer.id]);
  });
});

describe("renameProject", () => {
  it("updates name and updatedAt", async () => {
    const project = await createProject({ name: "原名", accent: "#000000" });
    await renameProject(project.id, "新名");

    const stored = await getProject(project.id);
    expect(stored?.name).toBe("新名");
    expect(stored!.updatedAt > project.updatedAt).toBe(true);
  });

  it("rejects an unknown project", async () => {
    await expect(renameProject("missing", "x")).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });
});

describe("deleteProject", () => {
  it("removes the project together with its messages, versions and preview data", async () => {
    const project = await createProject({ name: "待删", accent: "#000000" });
    await db.messages.put({
      id: "m1",
      projectId: project.id,
      role: "user",
      text: "hi",
      createdAt: new Date().toISOString(),
    });
    await db.versions.put({
      id: `${project.id}:1`,
      projectId: project.id,
      n: 1,
      html: "<html></html>",
      label: "首次生成",
      source: "generate",
      meta: {
        title: "t",
        pages: [],
        accent: "#6C5CE7",
        bytes: 13,
        lines: 1,
        fidCount: 0,
        collections: [],
        warnings: [],
        generatedAt: new Date().toISOString(),
        path: "generate",
      },
      createdAt: new Date().toISOString(),
    });
    await db.appData.put({
      projectId: project.id,
      collection: "bookings",
      id: "r1",
      data: "{}",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await deleteProject(project.id);

    expect(await getProject(project.id)).toBeUndefined();
    expect(await db.messages.where("projectId").equals(project.id).count()).toBe(0);
    expect(await db.versions.where("projectId").equals(project.id).count()).toBe(0);
    expect(await db.appData.where("[projectId+collection]").equals([project.id, "bookings"]).count()).toBe(0);
  });
});

describe("publish state", () => {
  it("stores slug, version and ownerToken on first publish", async () => {
    const project = await createProject({ name: "发布", accent: "#000000" });
    await recordPublished(project.id, { slug: "market", version: 3, ownerToken: "token-abc" });

    const stored = await getProject(project.id);
    expect(stored?.publishedSlug).toBe("market");
    expect(stored?.publishedVersion).toBe(3);
    expect(stored?.ownerToken).toBe("token-abc");
    expect(stored?.publishedAt).toBeTruthy();
  });

  it("keeps the ownerToken when updating an already published project", async () => {
    const project = await createProject({ name: "发布", accent: "#000000" });
    await recordPublished(project.id, { slug: "market", version: 1, ownerToken: "token-abc" });
    await recordPublished(project.id, { slug: "market", version: 2 });

    const stored = await getProject(project.id);
    expect(stored?.publishedVersion).toBe(2);
    expect(stored?.ownerToken).toBe("token-abc");
  });

  it("clears publish state on unpublish but keeps the ownerToken", async () => {
    const project = await createProject({ name: "发布", accent: "#000000" });
    await recordPublished(project.id, { slug: "market", version: 1, ownerToken: "token-abc" });
    await recordUnpublished(project.id);

    const stored = await getProject(project.id);
    expect(stored?.publishedSlug).toBeUndefined();
    expect(stored?.publishedVersion).toBeUndefined();
    expect(stored?.publishedAt).toBeUndefined();
    expect(stored?.ownerToken).toBe("token-abc");
  });
});

describe("publishButtonState", () => {
  const base = { id: "p", name: "n", accent: "#000000", createdAt: "", updatedAt: "" };

  it("is disabled without any runnable version", () => {
    expect(publishButtonState({ ...base, draftVersion: 0 })).toBe("no-version");
  });

  it("is publish when never published", () => {
    expect(publishButtonState({ ...base, draftVersion: 2 })).toBe("publish");
  });

  it("is up-to-date when the draft matches the published version", () => {
    expect(
      publishButtonState({ ...base, draftVersion: 2, publishedSlug: "s", publishedVersion: 2 }),
    ).toBe("up-to-date");
  });

  it("is update when the draft is ahead of the published version", () => {
    expect(
      publishButtonState({ ...base, draftVersion: 3, publishedSlug: "s", publishedVersion: 2 }),
    ).toBe("update");
  });
});
