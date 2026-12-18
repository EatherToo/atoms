import { Hono, type Context } from "hono";
import type { AppEnv } from "../types.js";
import { AppError, forbidden, invalidRequest, notFound } from "../lib/errors.js";
import { generateOwnerToken, hashOwnerToken, sha256Hex, verifyOwnerToken, verifySecret } from "../lib/owner.js";
import { isValidSlug } from "../lib/slug.js";
import { check } from "../lib/rate.js";
import type {
  BuiltMigration, BuiltWebFile, PrebuiltDeploymentDriver, PrebuiltDeploymentResult,
} from "../lib/prebuilt-deployment.js";

export interface PrebuiltRouteOptions {
  deployer?: PrebuiltDeploymentDriver;
}

const base = "/v1/prebuilt";
const MAX_WEB_BYTES = 20 * 1024 * 1024;
const MAX_WORKER_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 500;
const MAX_SQL_BYTES = 512 * 1024;
const encoder = new TextEncoder();

interface SiteRow {
  project_id: string; slug: string; template: "frontend" | "fullstack"; title: string;
  owner_token_hash: string; generation: number; active_release_id: string | null;
  pages_project: string | null; worker_name: string | null; database_id: string | null; url: string | null;
}

interface ReleaseRow {
  id: string; project_id: string; slug: string; template: "frontend" | "fullstack"; generation: number;
  source_revision: number; source_hash: string; idempotency_key: string; request_hash: string; status: string;
  pages_project: string | null; pages_deployment_id: string | null; worker_name: string | null;
  worker_deployment_id: string | null; database_id: string | null; url: string | null; error_code: string | null;
}

const badArtifact = (message = "invalid prebuilt artifact") => new AppError(422, "INVALID_ARTIFACT", message);
const now = () => new Date().toISOString();
const integer = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function decodeBase64(value: unknown): Uint8Array {
  if (typeof value !== "string" || value.length === 0 || value.length > 30_000_000 || value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw badArtifact();
  let decoded: string;
  try { decoded = atob(value); } catch { throw badArtifact(); }
  return Uint8Array.from(decoded, char => char.charCodeAt(0));
}

function artifactPath(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 256 || value.startsWith("/") ||
      /[\\\x00-\x1f:%?#]/.test(value)) throw badArtifact("invalid artifact path");
  const parts = value.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || part.startsWith(".") || part.startsWith("_"))) {
    throw badArtifact("invalid artifact path");
  }
  return value;
}

async function decodeFile(value: unknown, limit: number): Promise<BuiltWebFile> {
  if (!record(value) || typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256) || !integer(value.size)) {
    throw badArtifact();
  }
  const path = artifactPath(value.path);
  if (value.size > limit) throw new AppError(413, "ARTIFACT_TOO_LARGE", "artifact too large");
  const bytes = decodeBase64(value.contentBase64);
  if (bytes.byteLength !== value.size || await sha256Bytes(bytes) !== value.sha256) throw badArtifact("artifact digest mismatch");
  return { path, bytes, size: value.size, sha256: value.sha256 };
}

function decodeMigrations(value: unknown): BuiltMigration[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) throw badArtifact();
  const seen = new Set<string>();
  return value.map(item => {
    if (!record(item) || typeof item.id !== "string" || !/^\d{4}_[a-z0-9_-]{1,80}$/.test(item.id) ||
        typeof item.sql !== "string" || !item.sql.trim() || new TextEncoder().encode(item.sql).byteLength > MAX_SQL_BYTES ||
        !integer(item.size) || typeof item.sha256 !== "string" || seen.has(item.id)) throw badArtifact("invalid migration");
    seen.add(item.id);
    const sql = item.sql;
    if (encoder.encode(sql).byteLength !== item.size) throw badArtifact("migration size mismatch");
    return { id: item.id, sql, sha256: item.sha256, size: item.size };
  });
}

function releaseView(row: ReleaseRow, extra: Record<string, unknown> = {}) {
  return {
    releaseId: row.id, jobId: row.id, status: row.status, slug: row.slug, sourceRevision: row.source_revision,
    generation: row.generation, version: row.generation, ...(row.url ? { url: row.url } : {}),
    ...(row.error_code ? { error: { code: row.error_code, message: "prebuilt release failed" } } : {}),
    ...extra,
  };
}

export function createPrebuiltRoutes(options: PrebuiltRouteOptions = {}): Hono<AppEnv> {
  const route = new Hono<AppEnv>();
  const releaseById = (env: AppEnv["Bindings"], id: string) =>
    env.DB.prepare("SELECT * FROM prebuilt_releases WHERE id=?").bind(id).first<ReleaseRow>();
  const siteByProject = (env: AppEnv["Bindings"], projectId: string) =>
    env.DB.prepare("SELECT * FROM prebuilt_sites WHERE project_id=?").bind(projectId).first<SiteRow>();
  async function authorize(c: Context<AppEnv>) {
    c.header("Cache-Control", "no-store");
    if (!verifySecret(c.req.header("x-atoms-publish-key"), c.env.PUBLISH_KEY)) throw forbidden();
    if (c.req.method !== "GET" && !await check(c.env, "publish", c.req.header("cf-connecting-ip") ?? "unknown")) {
      throw new AppError(429, "RATE_LIMITED", "too many requests");
    }
  }
  route.post("/releases", async c => {
    await authorize(c);
    const key = c.req.header("idempotency-key");
    if (!key || !/^[a-zA-Z0-9:_-]{1,128}$/.test(key)) throw invalidRequest("missing Idempotency-Key");
    const raw = await c.req.text();
    if (encoder.encode(raw).byteLength > 32 * 1024 * 1024) throw new AppError(413, "ARTIFACT_TOO_LARGE", "artifact too large");
    let body: unknown;
    try { body = JSON.parse(raw); } catch { throw invalidRequest("expected JSON"); }
    if (!record(body)) throw invalidRequest();
    const { projectId, slug, template, sourceRevision, sourceHash, expectedGeneration, title = slug } = body;
    if (typeof projectId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(projectId) || typeof slug !== "string" ||
        !isValidSlug(slug) || (template !== "frontend" && template !== "fullstack") ||
        !integer(sourceRevision) || typeof sourceHash !== "string" || !/^[a-f0-9]{64}$/.test(sourceHash) ||
        !integer(expectedGeneration) || typeof title !== "string" || title.length > 256) throw invalidRequest();
    const requestHash = await sha256Hex(raw);
    if (expectedGeneration > 0 && !c.req.header("x-atoms-owner-token")) throw forbidden();
    let site = await siteByProject(c.env, projectId);
    if (site) {
      if (!await verifyOwnerToken(c.req.header("x-atoms-owner-token"), site.owner_token_hash)) throw forbidden();
      const existing = await c.env.DB.prepare("SELECT * FROM prebuilt_releases WHERE project_id=? AND idempotency_key=?")
        .bind(projectId, key).first<ReleaseRow>();
      if (existing) {
        if (existing.request_hash !== requestHash) throw new AppError(409, "IDEMPOTENCY_CONFLICT", "request changed");
        if (existing.status === "published") return c.json({ ok: true, data: releaseView(existing) }, 201);
        throw new AppError(409, "RELEASE_FAILED", "this release failed; use a new Idempotency-Key to retry");
      }
      if (site.template !== template) throw new AppError(409, "TEMPLATE_MISMATCH", "project template does not match");
      if (site.slug !== slug) throw new AppError(409, "SLUG_IMMUTABLE", "slug cannot be changed by an update");
      if (site.generation !== expectedGeneration) throw new AppError(409, "RELEASE_CONFLICT", "refresh the release state and try again");
    } else {
      const existing = await c.env.DB.prepare("SELECT * FROM prebuilt_releases WHERE project_id=? AND idempotency_key=?")
        .bind(projectId, key).first<ReleaseRow>();
      if (existing) throw new AppError(409, "RELEASE_FAILED", "this release failed; use a new Idempotency-Key to retry");
      if (expectedGeneration !== 0) throw new AppError(409, "RELEASE_CONFLICT", "new projects start at generation 0");
      if (await c.env.DB.prepare("SELECT 1 FROM prebuilt_sites WHERE slug=?").bind(slug).first()) {
        throw new AppError(409, "SLUG_TAKEN", "slug already taken");
      }
    }
    const rawFiles = body.webFiles;
    if (!Array.isArray(rawFiles) || rawFiles.length === 0 || rawFiles.length > MAX_FILES) throw badArtifact("invalid web file list");
    const webFiles: BuiltWebFile[] = [];
    const paths = new Set<string>();
    let webBytes = 0;
    for (const item of rawFiles) {
      const file = await decodeFile(item, MAX_WEB_BYTES);
      if (paths.has(file.path) || paths.has(file.path.toLowerCase())) throw badArtifact("duplicate file path");
      paths.add(file.path); paths.add(file.path.toLowerCase());
      webBytes += file.size;
      if (webBytes > MAX_WEB_BYTES) throw new AppError(413, "ARTIFACT_TOO_LARGE", "web artifact too large");
      webFiles.push(file);
    }
    if (!paths.has("index.html")) throw badArtifact("index.html is required");
    let worker: BuiltWebFile | undefined;
    if (template === "fullstack") {
      if (!record(body.worker)) throw badArtifact("Worker module is required");
      worker = await decodeFile(body.worker, MAX_WORKER_BYTES);
      if (worker.path !== "worker.js") throw badArtifact("Worker module must be worker.js");
    } else if (body.worker !== undefined && body.worker !== null) throw new AppError(422, "TEMPLATE_MISMATCH", "frontend cannot include a Worker");
    const migrations = decodeMigrations(body.migrations);
    if (template === "frontend" && migrations.length) throw new AppError(422, "TEMPLATE_MISMATCH", "frontend cannot include migrations");
    const deployer = options.deployer;
    if (!deployer) throw new AppError(503, "DEPLOYMENT_UNAVAILABLE", "deployment driver is not configured");
    const id = crypto.randomUUID();
    const createdAt = now();
    const generation = expectedGeneration + 1;
    const ownerToken = site ? undefined : generateOwnerToken();
    await c.env.DB.prepare(`INSERT INTO prebuilt_releases
      (id,project_id,slug,template,generation,source_revision,source_hash,idempotency_key,request_hash,status,created_at)
      VALUES(?,?,?,?,?,?,?,?,?, 'deploying', ?)`)
      .bind(id, projectId, slug, template, generation, sourceRevision, sourceHash, key, requestHash, createdAt).run();
    let deployed: PrebuiltDeploymentResult;
    try {
      deployed = await deployer.deploy({
        releaseId: id, projectId, slug, template, generation, title, webFiles, ...(worker ? { worker } : {}), migrations,
        ...(site?.pages_project ? { pagesProject: site.pages_project } : {}),
        ...(site?.worker_name ? { workerName: site.worker_name } : {}),
        ...(site?.database_id ? { databaseId: site.database_id } : {}),
      }, c.env);
    } catch (error) {
      await c.env.DB.prepare("UPDATE prebuilt_releases SET status='failed',error_code='DEPLOYMENT_FAILED' WHERE id=? AND status='deploying'")
        .bind(id).run();
      if (error instanceof AppError) throw error;
      throw new AppError(503, "DEPLOYMENT_FAILED", "deployment failed");
    }
    if (typeof deployed?.url !== "string" || !deployed.url.startsWith("https://") || !deployed.pagesProject ||
        !deployed.pagesDeploymentId || (template === "fullstack" && (!deployed.workerName || !deployed.workerDeploymentId || !deployed.databaseId))) {
      await c.env.DB.prepare("UPDATE prebuilt_releases SET status='failed',error_code='INVALID_DEPLOYMENT_RESULT' WHERE id=?").bind(id).run();
      throw new AppError(502, "INVALID_DEPLOYMENT_RESULT", "deployment returned incomplete resources");
    }
    const timestamp = now();
    const updRelease = c.env.DB.prepare(`UPDATE prebuilt_releases SET status='published',pages_project=?,pages_deployment_id=?,
      worker_name=?,worker_deployment_id=?,database_id=?,url=?,activated_at=?,error_code=NULL WHERE id=? AND status='deploying'`)
      .bind(deployed.pagesProject, deployed.pagesDeploymentId, deployed.workerName ?? null, deployed.workerDeploymentId ?? null,
        deployed.databaseId ?? null, deployed.url, timestamp, id);
    const result = site
      ? await c.env.DB.batch([
          c.env.DB.prepare(`UPDATE prebuilt_sites SET generation=?,active_release_id=?,pages_project=?,worker_name=?,
            database_id=?,url=?,updated_at=? WHERE project_id=? AND generation=?`)
            .bind(generation, id, deployed.pagesProject, deployed.workerName ?? null, deployed.databaseId ?? null, deployed.url, timestamp, projectId, expectedGeneration),
          c.env.DB.prepare(`UPDATE prebuilt_releases SET status='published',pages_project=?,pages_deployment_id=?,
            worker_name=?,worker_deployment_id=?,database_id=?,url=?,activated_at=?,error_code=NULL
            WHERE id=? AND EXISTS(SELECT 1 FROM prebuilt_sites WHERE project_id=? AND active_release_id=?)`)
            .bind(deployed.pagesProject, deployed.pagesDeploymentId, deployed.workerName ?? null, deployed.workerDeploymentId ?? null,
              deployed.databaseId ?? null, deployed.url, timestamp, id, projectId, id),
        ])
      : await c.env.DB.batch([
          c.env.DB.prepare(`INSERT INTO prebuilt_sites(project_id,slug,template,title,owner_token_hash,generation,
            active_release_id,pages_project,worker_name,database_id,url,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
            .bind(projectId, slug, template, title, await hashOwnerToken(ownerToken!), generation, id,
              deployed.pagesProject, deployed.workerName ?? null, deployed.databaseId ?? null, deployed.url, timestamp, timestamp),
          updRelease,
        ]);
    if (!result[0]?.meta.changes || !result[1]?.meta.changes) throw new AppError(409, "RELEASE_CONFLICT", "release state changed during deployment");
    const row = await releaseById(c.env, id);
    if (!row) throw new AppError(500, "RELEASE_MISSING", "release record missing");
    return c.json({ ok: true, data: releaseView(row, ownerToken ? { ownerToken } : {}) }, 201);
  });
  route.get("/releases/:id", async c => {
    await authorize(c);
    const row = await releaseById(c.env, c.req.param("id"));
    if (!row) throw notFound();
    const site = await siteByProject(c.env, row.project_id);
    if (!site || !await verifyOwnerToken(c.req.header("x-atoms-owner-token"), site.owner_token_hash)) throw forbidden();
    return c.json({ ok: true, data: releaseView(row) });
  });
  route.post("/sites/:slug/rollback", async c => {
    await authorize(c);
    let payload: unknown;
    try { payload = await c.req.json(); } catch { throw invalidRequest("expected JSON"); }
    if (!record(payload) || typeof payload.releaseId !== "string" || !integer(payload.expectedGeneration)) throw invalidRequest();
    const slug = c.req.param("slug");
    const site = await c.env.DB.prepare("SELECT * FROM prebuilt_sites WHERE slug=?").bind(slug).first<SiteRow>();
    if (!site) throw notFound();
    if (!await verifyOwnerToken(c.req.header("x-atoms-owner-token"), site.owner_token_hash)) throw forbidden();
    if (site.generation !== payload.expectedGeneration) throw new AppError(409, "RELEASE_CONFLICT", "refresh the release state and try again");
    if (site.active_release_id === payload.releaseId && site.url) {
      return c.json({ ok: true, data: { releaseId: site.active_release_id, version: site.generation, url: site.url } });
    }
    const target = await releaseById(c.env, payload.releaseId);
    if (!target || target.project_id !== site.project_id || target.status !== "published") throw notFound();
    if (!target.pages_project || !target.pages_deployment_id || !target.url ||
        (site.template === "fullstack" && (!target.worker_name || !target.worker_deployment_id))) {
      throw new AppError(409, "RELEASE_INCOMPLETE", "target release cannot be restored");
    }
    if (!options.deployer?.rollback) throw new AppError(503, "DEPLOYMENT_UNAVAILABLE", "deployment rollback is not configured");
    await options.deployer.rollback({
      releaseId: target.id, projectId: target.project_id, slug: target.slug, template: target.template,
      generation: site.generation + 1, url: target.url, pagesProject: target.pages_project,
      pagesDeploymentId: target.pages_deployment_id,
      ...(target.worker_name ? { workerName: target.worker_name } : {}),
      ...(target.worker_deployment_id ? { workerDeploymentId: target.worker_deployment_id } : {}),
      ...(target.database_id ? { databaseId: target.database_id } : {}),
    }, c.env);
    const generation = site.generation + 1;
    const updated = await c.env.DB.prepare(`UPDATE prebuilt_sites SET generation=?,active_release_id=?,updated_at=?
      WHERE project_id=? AND generation=?`).bind(generation, target.id, now(), site.project_id, site.generation).run();
    if (!updated.meta.changes) throw new AppError(409, "RELEASE_CONFLICT", "release state changed during rollback");
    return c.json({ ok: true, data: { releaseId: target.id, version: generation, url: target.url } });
  });
  return route;
}
