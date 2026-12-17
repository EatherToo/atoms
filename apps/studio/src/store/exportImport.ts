import { AtomsError } from "../lib/errors";
import { newId } from "../lib/id";
import { nowIso } from "../lib/time";
import { db } from "./dexie";
import type { AppRecord, Message, Project, ProjectExport, Version } from "./types";

/** slug 已被本地另一个项目以不同 ownerToken 占用：交由用户选择「作为副本导入」或取消。 */
export class ProjectImportConflictError extends AtomsError {
  readonly slug: string;

  constructor(slug: string) {
    super("SLUG_CONFLICT", `slug 已被本地其它项目占用：${slug}`);
    this.name = "ProjectImportConflictError";
    this.slug = slug;
  }
}

export async function exportProject(projectId: string): Promise<ProjectExport> {
  const project = await db.projects.get(projectId);
  if (!project) throw new AtomsError("PROJECT_NOT_FOUND", `项目不存在：${projectId}`);

  const [versions, messages, appData] = await Promise.all([
    db.versions.where("projectId").equals(projectId).toArray(),
    db.messages.where("projectId").equals(projectId).toArray(),
    db.appData.where("[projectId+collection]").between([projectId, ""], [projectId, "\uffff"]).toArray(),
  ]);

  // 只导出项目相关的四类实体：settings（含 apiKey / publishKey / mcpServers headers）永不进入导出文件。
  return {
    format: "atoms-project",
    version: 1,
    exportedAt: nowIso(),
    project,
    versions: versions.sort((left, right) => left.n - right.n),
    messages: messages.sort((left, right) => (left.createdAt < right.createdAt ? -1 : 1)),
    appData,
  };
}

export interface ImportOptions {
  /** slug 冲突时的选择：缺省抛 ProjectImportConflictError；'copy' = 作为副本导入（不接管线上） */
  onSlugConflict?: "copy";
}

function assertPayload(data: ProjectExport): void {
  if (data?.format !== "atoms-project") {
    throw new AtomsError("IMPORT_INVALID", "不是 Atoms 项目导出文件");
  }
  if (data.version !== 1) {
    throw new AtomsError("IMPORT_INVALID", `不支持的导出格式版本：${String(data.version)}`);
  }
  const project = data.project;
  if (!project || typeof project.id !== "string" || project.id === "") {
    throw new AtomsError("IMPORT_INVALID", "导出文件缺少项目 id");
  }
  if (!Array.isArray(data.versions) || !Array.isArray(data.messages) || !Array.isArray(data.appData)) {
    throw new AtomsError("IMPORT_INVALID", "导出文件结构不完整");
  }
  const foreign = [...data.versions, ...data.messages, ...data.appData].some(
    (item) => item.projectId !== project.id,
  );
  if (foreign) {
    throw new AtomsError("IMPORT_INVALID", "导出文件中的数据不属于该项目");
  }
}

export async function importProject(data: ProjectExport, options: ImportOptions = {}): Promise<Project> {
  assertPayload(data);

  const source = data.project;
  const existing = await db.projects.get(source.id);
  const targetId = existing ? newId() : source.id;

  let project: Project = {
    ...source,
    id: targetId,
    updatedAt: nowIso(),
    draftVersion: data.versions.reduce((max, version) => Math.max(max, version.n), 0),
  };

  if (project.publishedSlug !== undefined) {
    const owner = await db.projects.where("publishedSlug").equals(project.publishedSlug).toArray();
    const conflicting = owner.find(
      (candidate) => candidate.id !== source.id && candidate.ownerToken !== source.ownerToken,
    );
    if (conflicting) {
      if (options.onSlugConflict !== "copy") throw new ProjectImportConflictError(project.publishedSlug);
      project = {
        ...project,
        publishedSlug: undefined,
        publishedVersion: undefined,
        publishedAt: undefined,
        ownerToken: undefined,
      };
    }
  }

  const versions: Version[] = data.versions.map((version) => ({
    ...version,
    id: `${targetId}:${version.n}`,
    projectId: targetId,
  }));
  const messages: Message[] = data.messages.map((message) => ({ ...message, projectId: targetId }));
  const appData: AppRecord[] = data.appData.map((record) => ({ ...record, projectId: targetId }));

  await db.transaction("rw", [db.projects, db.versions, db.messages, db.appData], async () => {
    await db.projects.put(project);
    await db.versions.bulkPut(versions);
    await db.messages.bulkPut(messages);
    await db.appData.bulkPut(appData);
  });

  return project;
}
