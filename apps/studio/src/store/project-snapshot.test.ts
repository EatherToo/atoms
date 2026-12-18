import "fake-indexeddb/auto";
import { beforeEach, expect, it } from "vitest";
import { db } from "./dexie";
import { createProject, deleteProject, duplicateProject } from "./projectStore";
import { clearLocalData, countLocalData } from "./resetStore";
import {
  commitProjectSnapshot, getProjectSnapshot, listProjectSnapshots, pinProjectSnapshot, restoreProjectSnapshot,
} from "./project-snapshot";

let projectId: string;
const save = (baseRevision: number) => commitProjectSnapshot({
  projectId, template: "frontend", baseRevision,
  files: { "shared.ts": "共享", "index.ts": String(baseRevision) },
});

beforeEach(async () => {
  await clearLocalData();
  projectId = (await createProject({ name: "test", accent: "#000" })).id;
});

it("links a source revision to its assistant", async () => {
  await db.messages.put({ id: "m", projectId, role: "assistant", text: "", createdAt: "now" });
  const files = { "a.ts": "好" };
  const result = await commitProjectSnapshot({ projectId, template: "frontend", files, baseRevision: 0, messageId: "m" });
  files["a.ts"] = "changed";
  expect(await getProjectSnapshot(projectId)).toEqual(result);
  expect(result).toMatchObject({ files: { "a.ts": "好" }, bytes: 3, revision: 1 });
  expect(await db.messages.get("m")).toMatchObject({ sourceRevision: 1 });
  expect(await db.projects.get(projectId)).toMatchObject({ sourceRevision: 1, sourceTemplate: "frontend" });
  expect(await countLocalData()).toMatchObject({ revisions: 1 });
});

it("rolls back the revision and files when the message is missing", async () => {
  await expect(commitProjectSnapshot({ projectId, template: "frontend", files: { a: "1" }, baseRevision: 0, messageId: "missing" }))
    .rejects.toMatchObject({ code: "MESSAGE_NOT_FOUND" });
  expect(await getProjectSnapshot(projectId)).toBeUndefined();
  expect(await db.fileBlobs.count()).toBe(0);
});

it("accepts only one concurrent writer for a base revision", async () => {
  const results = await Promise.allSettled([save(0), save(0)]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "REVISION_CONFLICT" } });
});

it("rejects an in-place template switch", async () => {
  await save(0);
  await expect(commitProjectSnapshot({projectId, template: "fullstack", baseRevision: 1, files: { a: "1" }}))
    .rejects.toMatchObject({code: "TEMPLATE_MISMATCH"});
});

it("hashes the uploaded UTF-8 body independent of input order", async () => {
  const first = await save(0);
  const second = await commitProjectSnapshot({
    projectId, template: "frontend", baseRevision: 1, files: { "index.ts": "0", "shared.ts": "共享" },
  });
  const upload = new TextEncoder().encode(JSON.stringify({ files: first.files }));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", upload));
  expect(first.sourceSize).toBe(upload.length);
  expect(first.sourceHash).toBe(Array.from(digest, value => value.toString(16).padStart(2, "0")).join(""));
  expect(second.sourceHash).toBe(first.sourceHash);
});

it("reads the template version from the source manifest", async () => {
  const files = { "atoms.project.json": JSON.stringify({templateId: "frontend", templateVersion: "1.2.3"}) };
  const first = await commitProjectSnapshot({ projectId, template: "frontend", baseRevision: 0, files });
  expect(first.templateVersion).toBe("1.2.3");
});

it("rejects an inconsistent project manifest", async () => {
  const files = { "atoms.project.json": JSON.stringify({templateId: "fullstack", templateVersion: "1.0.0"}) };
  await expect(commitProjectSnapshot({ projectId, template: "frontend", baseRevision: 0, files }))
    .rejects.toMatchObject({code: "TEMPLATE_MISMATCH"});
});

it("restores into a new revision with the same source digest", async () => {
  const first = await save(0);
  await save(1);
  const restored = await restoreProjectSnapshot(projectId, 1);
  expect(restored).toMatchObject({ revision: 3, sourceHash: first.sourceHash, files: first.files });
  expect(await db.fileBlobs.count()).toBe(3);
  expect((await listProjectSnapshots(projectId)).map(r => r.revision)).toEqual([3, 2, 1]);
});

it("keeps uploading revisions beyond the 20 newest and collects unreferenced files on release", async () => {
  await save(0);
  const release = await pinProjectSnapshot(projectId, 1);
  for (let i = 1; i <= 21; i++) await save(i);
  expect((await getProjectSnapshot(projectId, 1))?.files["index.ts"]).toBe("0");
  expect(await getProjectSnapshot(projectId, 2)).toBeUndefined();
  await release();
  expect(await listProjectSnapshots(projectId)).toHaveLength(20);
  expect(await db.fileBlobs.count()).toBe(21);
});

it("preserves copied source after deleting its origin and cleans up the last copy", async () => {
  const first = await save(0);
  const copy = (await duplicateProject(projectId))!;
  await deleteProject(projectId);
  expect(await getProjectSnapshot(copy.id)).toMatchObject({ files: first.files });
  await deleteProject(copy.id);
  expect(await db.fileBlobs.count()).toBe(0);
  expect(await db.projectSnapshots.count()).toBe(0);
});
