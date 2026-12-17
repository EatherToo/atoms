import Dexie, { type Table } from "dexie";
import type { AppRecord, ImageRef, Message, Project, Setting, Usage, Version } from "./types";

export class AtomsDB extends Dexie {
  projects!: Table<Project, string>;
  messages!: Table<Message, string>;
  versions!: Table<Version, string>;
  appData!: Table<AppRecord, [string, string, string]>;
  settings!: Table<Setting, string>;
  usage!: Table<Usage, [string, string]>;
  images!: Table<ImageRef, string>;

  constructor(name = "atoms") {
    super(name);
    this.version(1).stores({
      projects: "id, updatedAt, publishedSlug",
      messages: "id, [projectId+createdAt], projectId",
      versions: "id, &[projectId+n], projectId",
      appData: "[projectId+collection+id], [projectId+collection]",
      settings: "key",
      usage: "[day+kind], day",
      images: "id, createdAt",
    });
  }
}

export const db = new AtomsDB();
