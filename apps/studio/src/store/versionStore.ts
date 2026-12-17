import { AtomsError } from "../lib/errors";
import { nowIso } from "../lib/time";
import { db } from "./dexie";
import { recordUsage } from "./usageStore";
import type { Version, VersionMeta, VersionSource } from "./types";

export const MAX_VERSIONS_PER_PROJECT = 20;

export interface CommitVersionInput {
  projectId: string;
  html: string;
  label: string;
  source: VersionSource;
  meta: VersionMeta;
  /** 关联的 assistant 消息：成功后写入 artifact */
  messageId?: string;
  usage?: { calls: number; promptTokens: number; completionTokens: number };
}

async function nextVersionNumber(projectId: string): Promise<number> {
  const project = await db.projects.get(projectId);
  if (!project) throw new AtomsError("PROJECT_NOT_FOUND", `项目不存在：${projectId}`);
  return project.draftVersion + 1;
}

async function insertVersion(input: CommitVersionInput, n: number, label: string): Promise<Version> {
  const version: Version = {
    id: `${input.projectId}:${n}`,
    projectId: input.projectId,
    n,
    html: input.html,
    label,
    source: input.source,
    meta: input.meta,
    createdAt: nowIso(),
  };
  await db.versions.put(version);
  return version;
}

/** 版本提交的唯一入口（03 §4.1）：编号、落库、推进草稿、写 artifact、累加用量、裁剪。 */
export async function commitVersion(input: CommitVersionInput): Promise<Version> {
  const version = await db.transaction(
    "rw",
    [db.projects, db.versions, db.messages],
    async () => {
      const n = await nextVersionNumber(input.projectId);
      const created = await insertVersion(input, n, input.label);
      await db.projects.update(input.projectId, { draftVersion: n, updatedAt: nowIso() });
      if (input.messageId !== undefined) {
        await db.messages.update(input.messageId, {
          artifact: {
            versionN: n,
            bytes: new TextEncoder().encode(input.html).length,
            label: input.label,
          },
        });
      }
      return created;
    },
  );

  if (input.usage) await recordUsage({ kind: "llm", ...input.usage });
  await pruneVersions(input.projectId);
  return version;
}

/** 超过 20 个版本时删最旧的，且不删当前草稿与已发布版本。 */
async function pruneVersions(projectId: string): Promise<void> {
  await db.transaction("rw", [db.projects, db.versions], async () => {
    const project = await db.projects.get(projectId);
    if (!project) return;
    const versions = await db.versions.where("projectId").equals(projectId).toArray();
    if (versions.length <= MAX_VERSIONS_PER_PROJECT) return;

    const removable = versions
      .filter((version) => version.n !== project.draftVersion && version.n !== project.publishedVersion)
      .sort((left, right) => left.n - right.n);
    const excess = versions.length - MAX_VERSIONS_PER_PROJECT;
    const doomed = removable.slice(0, excess);
    if (doomed.length < excess) return;
    await db.versions.bulkDelete(doomed.map((version) => version.id));
  });
}

export async function listVersions(projectId: string, limit?: number): Promise<Version[]> {
  const versions = await db.versions.where("projectId").equals(projectId).toArray();
  const sorted = versions.sort((left, right) => right.n - left.n);
  return limit === undefined ? sorted : sorted.slice(0, limit);
}

export async function getVersion(projectId: string, n: number): Promise<Version | undefined> {
  return db.versions.get(`${projectId}:${n}`);
}

export async function getDraftVersion(projectId: string): Promise<Version | undefined> {
  const project = await db.projects.get(projectId);
  if (!project || project.draftVersion === 0) return undefined;
  return getVersion(projectId, project.draftVersion);
}

/** 恢复旧版本 = 以旧 HTML 生成新版本，不删历史（03 §4.2）。 */
export async function restoreVersion(projectId: string, n: number): Promise<Version> {
  const target = await getVersion(projectId, n);
  if (!target) throw new AtomsError("VERSION_NOT_FOUND", `版本不存在：v${n}`);

  return commitVersion({
    projectId,
    html: target.html,
    label: `恢复到 v${n}`,
    source: "restore",
    meta: target.meta,
  });
}

/** 撤销 = 回到上一个版本，同样记录为新版本，因此撤销本身可被撤销（03 §4.3）。
 * 连续撤销必须单调回退：若当前草稿就是一条撤销版本，则从它声明的目标继续往回走，
 * 否则会在两个版本之间来回跳。 */
export async function undoVersion(projectId: string): Promise<Version> {
  const project = await db.projects.get(projectId);
  if (!project) throw new AtomsError("PROJECT_NOT_FOUND", `项目不存在：${projectId}`);

  const draft = await getVersion(projectId, project.draftVersion);
  const previous = draft ? (undoTargetOf(draft) ?? project.draftVersion - 1) : project.draftVersion - 1;

  const target = await nearestVersionAtOrBelow(projectId, previous);
  if (!target) throw new AtomsError("NOTHING_TO_UNDO", "没有可撤销的版本");

  return commitVersion({
    projectId,
    html: target.html,
    label: `撤销回 v${target.n}`,
    source: "restore",
    meta: target.meta,
  });
}

const UNDO_LABEL = /^撤销回 v(\d+)$/;

function undoTargetOf(version: Version): number | undefined {
  const matched = UNDO_LABEL.exec(version.label);
  return matched ? Number(matched[1]) - 1 : undefined;
}

/** 更早的版本可能已被 20 版本上限裁剪：向下找到最近的可用版本，找不到即无可撤销。 */
async function nearestVersionAtOrBelow(projectId: string, n: number): Promise<Version | undefined> {
  const versions = await db.versions.where("projectId").equals(projectId).toArray();
  return versions
    .filter((version) => version.n <= n)
    .sort((left, right) => right.n - left.n)[0];
}
