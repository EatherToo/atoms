import { AtomsError } from "../lib/errors";
import { newId } from "../lib/id";
import { nowIso } from "../lib/time";
import { db } from "./dexie";
import type { Project } from "./types";

export interface CreateProjectInput {
  name: string;
  accent: string;
  templateId?: string;
}

export async function createProject(input: CreateProjectInput): Promise<Project> {
  const timestamp = nowIso();
  const project: Project = {
    id: newId(),
    name: input.name,
    accent: input.accent,
    createdAt: timestamp,
    updatedAt: timestamp,
    draftVersion: 0,
    ...(input.templateId === undefined ? {} : { templateId: input.templateId }),
  };
  await db.projects.put(project);
  return project;
}

export async function getProject(projectId: string): Promise<Project | undefined> {
  return db.projects.get(projectId);
}

export async function listProjects(): Promise<Project[]> {
  const projects = await db.projects.toArray();
  return projects.sort((left, right) => (left.updatedAt < right.updatedAt ? 1 : -1));
}

async function patchProject(projectId: string, patch: Partial<Project>): Promise<void> {
  const updated = await db.projects.update(projectId, { ...patch, updatedAt: nowIso() });
  if (updated === 0) {
    throw new AtomsError("PROJECT_NOT_FOUND", `项目不存在：${projectId}`);
  }
}

export async function renameProject(projectId: string, name: string): Promise<void> {
  await patchProject(projectId, { name });
}

export async function deleteProject(projectId: string): Promise<void> {
  await db.transaction("rw", [db.projects, db.messages, db.versions, db.appData], async () => {
    await db.projects.delete(projectId);
    await db.messages.where("projectId").equals(projectId).delete();
    await db.versions.where("projectId").equals(projectId).delete();
    await db.appData
      .where("[projectId+collection]")
      .between([projectId, ""], [projectId, "\uffff"])
      .delete();
  });
}

export interface PublishRecord {
  slug: string;
  version: number;
  /** 仅首次发布由服务端返回 */
  ownerToken?: string;
}

export async function recordPublished(projectId: string, record: PublishRecord): Promise<void> {
  const patch: Partial<Project> = {
    publishedSlug: record.slug,
    publishedVersion: record.version,
    publishedAt: nowIso(),
  };
  if (record.ownerToken !== undefined) patch.ownerToken = record.ownerToken;
  await patchProject(projectId, patch);
}

export async function recordUnpublished(projectId: string): Promise<void> {
  await patchProject(projectId, {
    publishedSlug: undefined,
    publishedVersion: undefined,
    publishedAt: undefined,
  });
}

export type PublishButtonState = "no-version" | "publish" | "up-to-date" | "update";

/** 主按钮语义（03 §2.1）：无版本禁用 / 未发布 Publish / 已同步「已是最新」/ 有新版本 Update。 */
export function publishButtonState(project: Project): PublishButtonState {
  if (project.draftVersion === 0) return "no-version";
  if (project.publishedSlug === undefined || project.publishedVersion === undefined) return "publish";
  return project.draftVersion > project.publishedVersion ? "update" : "up-to-date";
}

/** Copy local content only; the copy is never connected to the original's published URL. */
export async function duplicateProject(projectId: string): Promise<Project | undefined> {
  const source = await db.projects.get(projectId);
  if (!source) return undefined;
  const id = newId();
  const timestamp = nowIso();
  const project: Project = {
    id,
    name: `${source.name} 副本`,
    accent: source.accent,
    createdAt: timestamp,
    updatedAt: timestamp,
    draftVersion: source.draftVersion,
    ...(source.templateId === undefined ? {} : { templateId: source.templateId }),
  };

  await db.transaction("rw", [db.projects, db.versions, db.messages, db.appData], async () => {
    await db.projects.put(project);
    const versions = await db.versions.where("projectId").equals(projectId).toArray();
    await db.versions.bulkPut(
      versions.map((version) => ({ ...version, id: `${id}:${version.n}`, projectId: id })),
    );
    const messages = await db.messages.where("projectId").equals(projectId).toArray();
    await db.messages.bulkPut(
      messages.map((message) => ({ ...message, id: newId(), projectId: id })),
    );
    const records = await db.appData
      .where("[projectId+collection]")
      .between([projectId, ""], [projectId, "\uffff"])
      .toArray();
    await db.appData.bulkPut(records.map((record) => ({ ...record, projectId: id })));
  });
  return project;
}
