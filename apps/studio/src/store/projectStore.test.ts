import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "./dexie";
import { createProject, deleteProject, getProject, listProjects, renameProject } from "./projectStore";
import { publishButtonState } from "./projectStore";
import { commitProjectSnapshot } from "./project-snapshot";

beforeEach(async () => {
  await db.projects.clear();
  await db.messages.clear();
  await db.projectSnapshots.clear();
  await db.fileBlobs.clear();
});

describe("createProject", () => {
  it("starts with no source revision and no publish state", async () => {
    const project = await createProject({ name: "市集预约", accent: "#6C5CE7" });

    expect(project.sourceRevision).toBeUndefined();
    expect(project.publishedSlug).toBeUndefined();
    expect(project.ownerToken).toBeUndefined();
    expect(await getProject(project.id)).toEqual(project);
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
  it("removes the project together with its messages, snapshots and file blobs", async () => {
    const project = await createProject({ name: "待删", accent: "#000000" });
    await db.messages.put({
      id: "m1",
      projectId: project.id,
      role: "user",
      text: "hi",
      createdAt: new Date().toISOString(),
    });
    await commitProjectSnapshot({
      projectId: project.id,
      template: "frontend",
      files: { "packages/web/src/App.tsx": "hi" },
      baseRevision: 0,
    });

    await deleteProject(project.id);

    expect(await getProject(project.id)).toBeUndefined();
    expect(await db.messages.where("projectId").equals(project.id).count()).toBe(0);
    expect(await db.projectSnapshots.where("projectId").equals(project.id).count()).toBe(0);
    expect(await db.fileBlobs.where("projectId").equals(project.id).count()).toBe(0);
  });
});

describe("publishButtonState", () => {
  const base = { id: "p", name: "n", accent: "#000000", createdAt: "", updatedAt: "" };

  it("is disabled without a source revision", () => {
    expect(publishButtonState(base)).toBe("no-version");
  });

  it("is publish when never published", () => {
    expect(publishButtonState({ ...base, sourceRevision: 2 })).toBe("publish");
  });

  it("is up-to-date when the source revision matches the published version", () => {
    expect(
      publishButtonState({ ...base, sourceRevision: 2, publishedSlug: "s", publishedVersion: 2 }),
    ).toBe("up-to-date");
  });

  it("is update when the source revision is ahead of the published version", () => {
    expect(
      publishButtonState({ ...base, sourceRevision: 3, publishedSlug: "s", publishedVersion: 2 }),
    ).toBe("update");
  });
});
