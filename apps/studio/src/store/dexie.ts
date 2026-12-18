import Dexie, { type Table } from "dexie";
import type { Message, Project, Setting, SourceBlob, SourceManifest, Usage } from "./types";

export class AtomsDB extends Dexie {
  projects!: Table<Project, string>;
  messages!: Table<Message, string>;
  settings!: Table<Setting, string>;
  usage!: Table<Usage, [string, string]>;
  projectSnapshots!: Table<SourceManifest, [string, number]>;
  fileBlobs!: Table<SourceBlob, [string, string]>;

  constructor(name = "atoms") {
    super(name);
    this.version(3).stores({
      projectSnapshots: "[projectId+revision], projectId",
      fileBlobs: "[projectId+hash], projectId",
      projects: "id, updatedAt, publishedSlug",
      messages: "id, [projectId+createdAt], projectId",
      settings: "key",
      usage: "[day+kind], day",
      versions: null,
      appData: null,
      images: null,
    });
  }
}

export const db = new AtomsDB();
