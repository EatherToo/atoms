import { AtomsError } from "../lib/errors";
import { newId } from "../lib/id";
import { sourceEntries } from "../lib/project-files";
import { nowIso } from "../lib/time";
import { db } from "./dexie";
import type { ProjectTemplate, SourceManifest, SourceMetadata } from "./types";

export const MAX_SOURCE_REVISIONS = 20;

export type { ProjectTemplate } from "./types";
export interface ProjectSnapshot extends SourceMetadata {
  files: Record<string, string>;
}

export interface CommitProjectSnapshotInput {
  projectId: string;
  template: ProjectTemplate;
  templateVersion?: string;
  files: Record<string, string>;
  baseRevision: number;
  label?: string;
  messageId?: string;
}

const encoder = new TextEncoder();
async function hash(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function history(projectId: string) {
  return db.projectSnapshots.where("projectId").equals(projectId).reverse();
}

export async function listProjectSnapshots(projectId: string): Promise<SourceMetadata[]> {
  return (await history(projectId).toArray()).map(({ pins, entries, ...meta }) => meta);
}

async function trim(projectId: string) {
  const rows = await history(projectId).toArray();
  if (rows.length <= MAX_SOURCE_REVISIONS) return;
  const kept = new Set<string>();
  const removed = new Set<string>();
  const dropped: [string, number][] = [];
  const now = Date.now();
  rows.forEach((row, index) => {
    const drop = index >= MAX_SOURCE_REVISIONS && !Object.values(row.pins).some(expiry => expiry > now);
    if (drop) dropped.push([projectId, row.revision]);
    for (const entry of row.entries) (drop ? removed : kept).add(entry.hash);
  });
  await db.projectSnapshots.bulkDelete(dropped);
  await db.fileBlobs.bulkDelete([...removed].filter(key => !kept.has(key)).map(key => [projectId, key]));
}

function readTemplateVersion(input: CommitProjectSnapshotInput): string {
  const raw = input.files["atoms.project.json"];
  if (raw === undefined) return input.templateVersion ?? "1.0.0";
  let manifest: { templateId?: string; templateVersion?: string };
  try {
    manifest = JSON.parse(raw);
  } catch {
    throw new AtomsError("TEMPLATE_MISMATCH", "工程清单格式错误");
  }
  if (manifest?.templateId !== input.template || typeof manifest.templateVersion !== "string" ||
      !manifest.templateVersion || (input.templateVersion !== undefined && input.templateVersion !== manifest.templateVersion)) {
    throw new AtomsError("TEMPLATE_MISMATCH", "工程清单与模板不一致");
  }
  return manifest.templateVersion;
}

export async function commitProjectSnapshot(input: CommitProjectSnapshotInput): Promise<ProjectSnapshot> {
  const { projectId, template, baseRevision, label, messageId } = input;
  const templateVersion = readTemplateVersion(input);
  const pairs = sourceEntries(input.files);
  const files = Object.fromEntries(pairs);
  const body = encoder.encode(JSON.stringify({ files }));
  // Finish WebCrypto before opening the IDB transaction so it cannot auto-commit during hashing.
  let bytes = 0;
  const entries = await Promise.all(pairs.map(async ([path, text]) => {
    const data = encoder.encode(text);
    bytes += data.length;
    return { path, hash: await hash(data) };
  }));
  const sourceHash = await hash(body);
  const tables = [db.projects, db.projectSnapshots, db.fileBlobs, db.messages];
  return db.transaction("rw", tables, async () => {
    const project = await db.projects.get(projectId);
    if (!project) throw new AtomsError("PROJECT_NOT_FOUND", "项目不存在");
    if ((project.sourceRevision ?? 0) !== baseRevision) throw new AtomsError("REVISION_CONFLICT", "工程版本已更新");
    if (project.sourceTemplate && project.sourceTemplate !== template) {
      throw new AtomsError("TEMPLATE_MISMATCH", "工程模板与原项目不符");
    }
    const revision = baseRevision + 1;
    const meta: SourceMetadata = {
      projectId, template, templateVersion, revision, parentRevision: baseRevision,
      sourceHash, sourceSize: body.length, bytes, createdAt: nowIso(), label: label ?? `工程版本 ${revision}`,
    };
    const unique = new Map(entries.map(({ path, hash }) => [hash, files[path]!]));
    const existing = await db.fileBlobs.where("projectId").equals(projectId).primaryKeys();
    for (const [, key] of existing) unique.delete(key);
    await db.fileBlobs.bulkAdd(Array.from(unique, ([hash, content]) => ({ projectId, hash, content })));
    await db.projectSnapshots.add({ ...meta, entries, pins: {} });
    await db.projects.update(projectId, { sourceRevision: revision, sourceTemplate: template, updatedAt: meta.createdAt });
    if (messageId !== undefined) {
      const message = await db.messages.get(messageId);
      if (message?.projectId !== projectId || message.role !== "assistant") {
        throw new AtomsError("MESSAGE_NOT_FOUND", "没有匹配的助手消息");
      }
      await db.messages.update(messageId, { sourceRevision: revision });
    }
    await trim(projectId);
    return { ...meta, files };
  });
}

export async function getProjectSnapshot(projectId: string, revision?: number): Promise<ProjectSnapshot | undefined> {
  return db.transaction("r", [db.projectSnapshots, db.fileBlobs], async () => {
    const row = revision === undefined ? await history(projectId).first() : await db.projectSnapshots.get([projectId, revision]);
    if (!row) return undefined;
    const { entries, pins, ...meta } = row;
    const blobs = await db.fileBlobs.bulkGet(entries.map(entry => [projectId, entry.hash]));
    const files = Object.fromEntries(entries.map(({ path }, i) => {
      const blob = blobs[i];
      if (!blob) throw new AtomsError("SOURCE_INCOMPLETE", `缺少源码文件：${path}`);
      return [path, blob.content];
    }));
    return { ...meta, files };
  });
}

export async function restoreProjectSnapshot(projectId: string, revision: number, baseRevision?: number): Promise<ProjectSnapshot> {
  const base = baseRevision ?? (await db.projects.get(projectId))?.sourceRevision ?? 0;
  const original = await getProjectSnapshot(projectId, revision);
  if (!original) throw new AtomsError("REVISION_NOT_FOUND", "工程版本不存在");
  return commitProjectSnapshot({ ...original, baseRevision: base, label: `恢复工程版本 ${revision}` });
}

export async function pinProjectSnapshot(projectId: string, revision: number): Promise<() => Promise<void>> {
  const token = newId();
  await db.transaction("rw", db.projectSnapshots, async () => {
    const row = await db.projectSnapshots.get([projectId, revision]);
    if (!row) throw new AtomsError("REVISION_NOT_FOUND", "工程版本不存在");
    // A closed upload tab cannot call release. Expire its lease on the next trim.
    row.pins[token] = Date.now() + 24 * 60 * 60 * 1000;
    await db.projectSnapshots.put(row);
  });
  return async () => {
    await db.transaction("rw", [db.projectSnapshots, db.fileBlobs], async () => {
      const row: SourceManifest | undefined = await db.projectSnapshots.get([projectId, revision]);
      if (!row?.pins[token]) return;
      delete row.pins[token];
      await db.projectSnapshots.put(row);
      await trim(projectId);
    });
  };
}
