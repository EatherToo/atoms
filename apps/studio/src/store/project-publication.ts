import { AtomsError } from "../lib/errors";
import { nowIso } from "../lib/time";
import { db } from "./dexie";

export interface Publication {
  jobId: string;
  status: string;
  slug: string;
  sourceRevision: number;
  error?: { code: string; message: string };
}

export interface JobResponse extends Publication {
  ownerToken?: string;
  version?: number;
  url?: string;
  releaseId?: string;
}

declare module "./types" {
  interface Project {
    publication?: Publication;
    hostedRelease?: { generation: number; url: string; releaseId: string };
  }
}

export function pendingPublication(job?: Publication) {
  return Boolean(job && !["published", "failed", "cancelled", "expired", "superseded"].includes(job.status));
}

export async function savePublication(projectId: string, job: JobResponse, previousJobId?: string) {
  return db.transaction("rw", db.projects, async () => {
    const project = await db.projects.get(projectId);
    if (!project) throw new AtomsError("PROJECT_NOT_FOUND", "项目不存在");
    const current = project.publication;
    if (current?.jobId !== previousJobId || (current?.jobId === job.jobId && !pendingPublication(current))) {
      throw new AtomsError("RELEASE_CONFLICT", "任务状态已更新，请重新查看");
    }
    const { jobId, sourceRevision, slug, status, error } = job;
    project.publication = { jobId, sourceRevision, slug, status, error };
    if (job.ownerToken) project.ownerToken = job.ownerToken;
    if (status === "published") {
      if (!job.version || !job.releaseId || !job.url?.startsWith("https://")) {
        throw new AtomsError("INVALID_RESPONSE", "发布结果不完整");
      }
      project.publishedVersion = sourceRevision;
      project.publishedSlug = slug;
      project.publishedAt = project.updatedAt = nowIso();
      project.hostedRelease = { generation: job.version, releaseId: job.releaseId, url: job.url };
    }
    await db.projects.put(project);
  });
}
