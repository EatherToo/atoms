import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { AtomsDB } from "./dexie";

let db: AtomsDB;

beforeEach(async () => {
  db = new AtomsDB(`atoms-test-${Math.random().toString(36).slice(2)}`);
  await db.open();
});

describe("AtomsDB schema v1", () => {
  it("declares every table from 03 §2", () => {
    expect(db.tables.map((table) => table.name).sort()).toEqual([
      "appData",
      "images",
      "messages",
      "projects",
      "settings",
      "usage",
      "versions",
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

  it("gives versions a unique [projectId+n] compound index", () => {
    const compound = db.versions.schema.indexes.find((index) => index.name === "[projectId+n]");
    expect(compound?.unique).toBe(true);
  });

  it("uses [projectId+collection+id] as the appData primary key", () => {
    expect(db.appData.schema.primKey.name).toBe("[projectId+collection+id]");
    expect(db.appData.schema.indexes.map((index) => index.name)).toContain("[projectId+collection]");
  });

  it("uses [day+kind] as the usage primary key", () => {
    expect(db.usage.schema.primKey.name).toBe("[day+kind]");
  });
});
