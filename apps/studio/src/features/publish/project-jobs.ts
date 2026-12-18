import { newId } from "../../lib/id";
import { AtomsError } from "../../lib/errors";
import { getProject } from "../../store/projectStore";
import { getProjectSnapshot, pinProjectSnapshot } from "../../store/project-snapshot";
import { savePublication, type JobResponse } from "../../store/project-publication";
import { readPublishKey } from "../../store/settingsStore";
import { request } from "./publish-client";
import {
  buildProjectInBrowser,
  bytesToBase64,
  workerApiBase,
  type BuildStage, type ProjectBuildArtifact,
} from "./project-artifact";

const base = "/v1/prebuilt/releases";

interface PublishOptions {
  buildArtifact?: typeof buildProjectInBrowser;
  onStage?: (stage: BuildStage | "uploading") => void;
  signal?: AbortSignal;
}

export async function publishSnapshot(projectId: string, revision: number, slug: string, options: PublishOptions = {}) {
  const project = await getProject(projectId);
  if (!project) throw new AtomsError("PROJECT_NOT_FOUND", "项目不存在");
  const publishKey = await readPublishKey();
  if (!publishKey) throw new AtomsError("FORBIDDEN", "请填写发布许可码");
  const snapshot = await getProjectSnapshot(projectId, revision);
  if (!snapshot) throw new AtomsError("REVISION_NOT_FOUND", "源码版本不存在");
  const release = await pinProjectSnapshot(projectId, revision);
  try {
    const build = options.buildArtifact ?? buildProjectInBrowser;
    const apiBase = snapshot.template === "fullstack" ? await workerApiBase(projectId) : undefined;
    if (snapshot.template === "fullstack" && !apiBase) {
      throw new AtomsError("WORKERS_ADDRESS_UNAVAILABLE", "无法确定 Cloudflare Workers 地址，暂时无法构建全栈应用");
    }
    const artifact: ProjectBuildArtifact = await build(snapshot.files, revision, options.onStage, options.signal, apiBase);
    if (artifact.template !== snapshot.template) {
      throw new AtomsError("TEMPLATE_MISMATCH", "浏览器构建产物与工程模板不一致");
    }
    const headers = new Headers({ "X-Atoms-Publish-Key": publishKey, "Content-Type": "application/json" });
    if (project.ownerToken) headers.set("X-Atoms-Owner-Token", project.ownerToken);
    headers.set("Idempotency-Key", newId());
    const webFiles = artifact.webFiles.map(file => ({
      path: file.path, contentBase64: bytesToBase64(file.bytes), size: file.size, sha256: file.sha256,
    }));
    const worker = artifact.worker && {
      path: artifact.worker.path, contentBase64: bytesToBase64(artifact.worker.bytes),
      size: artifact.worker.size, sha256: artifact.worker.sha256,
    };
    options.onStage?.("uploading");
    const data = await request<JobResponse>(base, {
      headers, method: "POST", redirect: "error", cache: "no-store",
      body: JSON.stringify({
        projectId, slug, template: snapshot.template, sourceRevision: revision, sourceHash: snapshot.sourceHash,
        expectedGeneration: project.hostedRelease?.generation ?? 0, webFiles,
        ...(worker ? { worker, migrations: artifact.migrations ?? [] } : {}),
        ...(project.name ? { title: project.name } : {}),
      }),
    });
    if (data.slug !== slug || data.sourceRevision !== revision || data.releaseId !== data.jobId ||
        data.status !== "published" || !data.url || !data.version) {
      throw new AtomsError("INVALID_RESPONSE", "发布结果不完整");
    }
    await savePublication(projectId, data, project.publication?.jobId);
    return data;
  } finally {
    await release();
  }
}
