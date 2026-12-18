import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { AtomsDB } from "./dexie";

let db: AtomsDB;

beforeEach(async () => {
  db = new AtomsDB(`atoms-test-${Math.random().toString(36).slice(2)}`);
  await db.open();
});

describe("AtomsDB schema", () => {
  it("declares only the project-chain tables", () => {
    expect(db.tables.map((table) => table.name).sort()).toEqual([
      "fileBlobs",
      "messages",
      "projectSnapshots",
      "projects",
      "settings",
      "usage",
    ]);
  });

  it("indexes projects by updatedAt and publishedSlug", () => {
    const indexes = db.projects.schema.indexes.map((index) => index.name);
    expect(indexes).toContain("updatedAt");
    expect(indexes).toContain("publishedSlug");
  });

  it("gives messages a [projectId+createdAt] compound index", () => {
    const indexes = db.messages.schema.indexes.map((index) => index.name);
    expect(indexes).toContain("[projectId+createdAt]");
  });

  it("gives snapshots a [projectId+revision] compound primary key", () => {
    expect(db.projectSnapshots.schema.primKey.name).toBe("[projectId+revision]");
  });

  it("deduplicates blobs by [projectId+hash]", () => {
    expect(db.fileBlobs.schema.primKey.name).toBe("[projectId+hash]");
  });

  it("uses [day+kind] as the usage primary key", () => {
    expect(db.usage.schema.primKey.name).toBe("[day+kind]");
  });
});
