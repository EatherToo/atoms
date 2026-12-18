import { AtomsError } from "../lib/errors";
import { newId } from "../lib/id";
import { nowIso } from "../lib/time";
import { db } from "./dexie";
import type { Project } from "./types";

export interface CreateProjectInput {
  name: string;
  accent: string;
}

export async function createProject(input: CreateProjectInput): Promise<Project> {
  const timestamp = nowIso();
  const project: Project = {
    id: newId(),
    name: input.name,
    accent: input.accent,
    createdAt: timestamp,
    updatedAt: timestamp,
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

export async function setClarification(projectId: string, clarification: Project["clarification"]) {
  await patchProject(projectId, { clarification });
}

export async function deleteProject(projectId: string): Promise<void> {
  await db.transaction("rw", [db.projects, db.messages, db.projectSnapshots, db.fileBlobs], async () => {
    await db.projects.delete(projectId);
    await db.projectSnapshots.where("projectId").equals(projectId).delete();
    await db.fileBlobs.where("projectId").equals(projectId).delete();
    await db.messages.where("projectId").equals(projectId).delete();
  });
}

export type PublishButtonState = "no-version" | "publish" | "up-to-date" | "update";

/** 主按钮语义：无工程版本禁用 / 未发布 Publish / 已同步「已是最新」/ 有新版本 Update。 */
export function publishButtonState(project: Project): PublishButtonState {
  const revision = project.sourceRevision ?? 0;
  if (revision === 0) return "no-version";
  if (project.publishedSlug === undefined || project.publishedVersion === undefined) return "publish";
  return revision > project.publishedVersion ? "update" : "up-to-date";
}

/** Copy local content only; the copy is never connected to the original's published URL. */
export async function duplicateProject(projectId: string): Promise<Project | undefined> {
  const source = await db.projects.get(projectId);
  if (!source) return undefined;
  const id = newId();
  const timestamp = nowIso();
  const project: Project = { id, name: `${source.name} 副本`, accent: source.accent, createdAt: timestamp, updatedAt: timestamp };

  await db.transaction("rw", [db.projects, db.messages, db.projectSnapshots, db.fileBlobs], async () => {
    const current = await db.projects.get(projectId);
    if (!current) throw new AtomsError("PROJECT_NOT_FOUND", "原项目已被删除");
    project.sourceRevision = current.sourceRevision;
    project.sourceTemplate = current.sourceTemplate;
    const snapshots = await db.projectSnapshots.where("projectId").equals(projectId).toArray();
    const blobs = await db.fileBlobs.where("projectId").equals(projectId).toArray();
    await db.projectSnapshots.bulkAdd(snapshots.map(row => ({ ...row, projectId: id, pins: {} })));
    await db.fileBlobs.bulkAdd(blobs.map(row => ({ ...row, projectId: id })));
    await db.projects.put(project);
    const messages = await db.messages.where("projectId").equals(projectId).toArray();
    await db.messages.bulkPut(messages.map((message) => ({ ...message, id: newId(), projectId: id })));
  });
  return project;
}
