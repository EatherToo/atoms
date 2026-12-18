import { blake3 } from "@noble/hashes/blake3.js";
import { AppError } from "./errors.js";
import type {
  BuiltWebFile, PrebuiltDeploymentDriver, PrebuiltDeploymentRequest, PrebuiltDeploymentResult,
  PrebuiltRollbackRequest,
} from "./prebuilt-deployment.js";

export interface CloudflareDeployEnv {
  CF_ACCOUNT_ID?: string;
  CF_DEPLOY_TOKEN?: string;
  CF_WORKERS_SUBDOMAIN?: string;
}

const api = "https://api.cloudflare.com/client/v4";
const encoder = new TextEncoder();
const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", json: "application/json", svg: "image/svg+xml",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2",
  txt: "text/plain; charset=utf-8", wasm: "application/wasm",
};

function base64(bytes: Uint8Array): string {
  let result = "";
  for (let offset = 0; offset < bytes.length; offset += 0x6000) {
    const part = bytes.subarray(offset, offset + 0x6000);
    result += btoa(String.fromCharCode(...part));
  }
  return result;
}

function pagesAssetHash(file: BuiltWebFile): string {
  const contentType = MIME[file.path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
  const extension = file.path.split(".").pop() ?? "";
  const input = new Uint8Array(encoder.encode(base64(file.bytes)).length + encoder.encode(extension).length);
  input.set(encoder.encode(base64(file.bytes)));
  input.set(encoder.encode(extension), input.length - encoder.encode(extension).length);
  return [...blake3(input).slice(0, 16)].map(value => value.toString(16).padStart(2, "0")).join("");
}

function contentType(file: BuiltWebFile): string {
  return MIME[file.path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

function resourcePrefix(projectId: string): Promise<string> {
  return crypto.subtle.digest("SHA-256", encoder.encode(projectId)).then(hash =>
    [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 20));
}

interface CfResult<T> { success: boolean; result: T; errors?: { code?: number; message?: string }[] }

async function request<T>(token: string, path: string, init: RequestInit = {}, optional = false): Promise<{ response: Response; body: CfResult<T> | null }> {
  const response = await fetch(`${api}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.headers ? Object.fromEntries(new Headers(init.headers)) : {}) },
  });
  let body: CfResult<T> | null = null;
  try { body = await response.json<CfResult<T>>(); } catch { /* invalid JSON from provider */ }
  if (!response.ok || !body?.success) {
    if (optional && response.status === 404) return { response, body };
    throw new AppError(502, "CLOUDFLARE_API_ERROR", `Cloudflare API request failed (${response.status}, ${body?.errors?.[0]?.code ?? "no-code"})`);
  }
  return { response, body };
}

async function ensurePagesProject(env: Required<Pick<CloudflareDeployEnv, "CF_ACCOUNT_ID" | "CF_DEPLOY_TOKEN">>, name: string) {
  const base = `/accounts/${env.CF_ACCOUNT_ID}/pages/projects/${encodeURIComponent(name)}`;
  const existing = await request<{ name: string; subdomain?: string; production_branch?: string }>(env.CF_DEPLOY_TOKEN, base, {}, true);
  if (existing.response.ok) return existing.body!.result;
  const created = await request<{ name: string; subdomain?: string }>(env.CF_DEPLOY_TOKEN, `/accounts/${env.CF_ACCOUNT_ID}/pages/projects`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, production_branch: "main" }),
  });
  return created.body!.result;
}

async function uploadPages(
  env: Required<Pick<CloudflareDeployEnv, "CF_ACCOUNT_ID" | "CF_DEPLOY_TOKEN">>,
  project: string,
  files: BuiltWebFile[],
  releaseId: string,
): Promise<{ id: string; url: string; project: string }> {
  const token = env.CF_DEPLOY_TOKEN;
  const hashes = files.map(pagesAssetHash);
  const tokenResult = await request<{ jwt: string }>(token, `/accounts/${env.CF_ACCOUNT_ID}/pages/projects/${project}/upload-token`);
  const jwt = tokenResult.body!.result.jwt;
  const missing = await request<string[]>(jwt, "/pages/assets/check-missing", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hashes }),
  });
  let missingSet = new Set(missing.body!.result);
  const pending: { key: string; value: string; metadata: { contentType: string }; base64: true }[] = [];
  const upload = async () => {
    if (!pending.length) return;
    await request<unknown>(jwt, "/pages/assets/upload", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(pending.splice(0)),
    });
  };
  for (let i = 0; i < files.length; i += 1) {
    const hash = hashes[i]!;
    if (!missingSet.has(hash)) continue;
    missingSet.delete(hash);
    pending.push({ key: hash, value: base64(files[i]!.bytes), metadata: { contentType: contentType(files[i]!) }, base64: true });
    if (pending.length >= 25) await upload();
  }
  await upload();
  await request<unknown>(jwt, "/pages/assets/upsert-hashes", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hashes }),
  });
  const manifest = Object.fromEntries(files.map((file, index) => [`/${file.path}`, hashes[index]!]));
  const form = new FormData();
  form.set("manifest", JSON.stringify(manifest));
  form.set("branch", "main");
  form.set("commit_message", `Atoms browser build ${releaseId}`.slice(0, 256));
  const deployed = await request<{ id: string; url?: string }>(token, `/accounts/${env.CF_ACCOUNT_ID}/pages/projects/${project}/deployments`, {
    method: "POST", body: form,
  });
  return { id: deployed.body!.result.id, url: `https://${project}.pages.dev`, project };
}

async function ensureD1(
  env: Required<Pick<CloudflareDeployEnv, "CF_ACCOUNT_ID" | "CF_DEPLOY_TOKEN">>,
  name: string,
): Promise<string> {
  const listed = await request<{ uuid: string; name: string }[]>(env.CF_DEPLOY_TOKEN, `/accounts/${env.CF_ACCOUNT_ID}/d1/database?per_page=100`);
  const found = listed.body!.result.find(item => item.name === name);
  if (found) return found.uuid;
  const created = await request<{ uuid: string }>(env.CF_DEPLOY_TOKEN, `/accounts/${env.CF_ACCOUNT_ID}/d1/database`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }),
  });
  return created.body!.result.uuid;
}

async function queryD1(env: Required<Pick<CloudflareDeployEnv, "CF_ACCOUNT_ID" | "CF_DEPLOY_TOKEN">>, db: string, sql: string, params: unknown[] = []) {
  return request<unknown>(env.CF_DEPLOY_TOKEN, `/accounts/${env.CF_ACCOUNT_ID}/d1/database/${db}/query`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sql, params }),
  });
}

async function applyMigrations(
  env: Required<Pick<CloudflareDeployEnv, "CF_ACCOUNT_ID" | "CF_DEPLOY_TOKEN">>,
  db: string,
  migrations: PrebuiltDeploymentRequest["migrations"],
) {
  await queryD1(env, db, "CREATE TABLE IF NOT EXISTS _atoms_migrations (id TEXT PRIMARY KEY, sha256 TEXT NOT NULL, applied_at TEXT NOT NULL)");
  const applied = await queryD1(env, db, "SELECT id,sha256 FROM _atoms_migrations");
  const rows = ((applied.body!.result as { results?: { id: string; sha256: string }[] }[] | undefined)?.[0]?.results ?? []);
  const seen = new Map(rows.map(row => [row.id, row.sha256]));
  for (const migration of migrations) {
    if (seen.has(migration.id)) {
      if (seen.get(migration.id) !== migration.sha256) throw new AppError(409, "MIGRATION_CONFLICT", "migration hash changed");
      continue;
    }
    await queryD1(env, db, migration.sql);
    await queryD1(env, db, "INSERT INTO _atoms_migrations(id,sha256,applied_at) VALUES(?,?,?)", [migration.id, migration.sha256, new Date().toISOString()]);
  }
}

async function deployWorker(
  env: CloudflareDeployEnv,
  requestData: PrebuiltDeploymentRequest,
  name: string,
  databaseId: string,
  appOrigin: string,
): Promise<string> {
  const strictEnv = env as Required<Pick<CloudflareDeployEnv, "CF_ACCOUNT_ID" | "CF_DEPLOY_TOKEN">>;
  const token = strictEnv.CF_DEPLOY_TOKEN;
  const metadata = {
    main_module: "worker.js",
    compatibility_date: "2025-11-01",
    bindings: [
      { type: "d1", name: "DB", database_id: databaseId },
      { type: "plain_text", name: "APP_ORIGIN", text: appOrigin },
    ],
  };
  const form = new FormData();
  form.set("metadata", JSON.stringify(metadata));
  form.set("worker.js", new File([requestData.worker!.bytes], "worker.js", { type: "application/javascript+module" }));
  await request<unknown>(token, `/accounts/${strictEnv.CF_ACCOUNT_ID}/workers/scripts/${name}`, { method: "PUT", body: form });
  const versions = await request<{ deployments?: { versions?: { version_id: string }[] }[] }>(
    token, `/accounts/${strictEnv.CF_ACCOUNT_ID}/workers/scripts/${name}/deployments`,
  );
  const version = versions.body!.result.deployments?.[0]?.versions?.[0]?.version_id;
  if (!version) throw new AppError(502, "WORKER_VERSION_MISSING", "Cloudflare did not return the deployed Worker version");
  return version;
}

async function enableWorkersDev(env: Required<Pick<CloudflareDeployEnv, "CF_ACCOUNT_ID" | "CF_DEPLOY_TOKEN">>, name: string) {
  await request<unknown>(env.CF_DEPLOY_TOKEN, `/accounts/${env.CF_ACCOUNT_ID}/workers/scripts/${encodeURIComponent(name)}/subdomain`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true }),
  });
}

export async function deployPrebuiltWithCloudflare(requestData: PrebuiltDeploymentRequest, rawEnv: unknown): Promise<PrebuiltDeploymentResult> {
  const env = rawEnv as CloudflareDeployEnv;
  if (!env.CF_ACCOUNT_ID || !env.CF_DEPLOY_TOKEN) throw new AppError(503, "DEPLOYMENT_UNAVAILABLE", "Cloudflare deployment is not configured");
  const strict = env as Required<Pick<CloudflareDeployEnv, "CF_ACCOUNT_ID" | "CF_DEPLOY_TOKEN">>;
  const short = await resourcePrefix(requestData.projectId);
  const pagesProject = requestData.pagesProject ?? `atoms-app-${short}`;
  if (!/^atoms-app-[a-f0-9]{20}$/.test(pagesProject)) throw new AppError(400, "RESOURCE_MISMATCH", "unexpected Pages project name");
  const workerName = requestData.workerName ?? `atoms-app-${short}-api`;
  if (!/^atoms-app-[a-f0-9]{20}-api$/.test(workerName)) throw new AppError(400, "RESOURCE_MISMATCH", "unexpected Worker name");
  const workersSubdomain = env.CF_WORKERS_SUBDOMAIN?.replace(/\.workers\.dev$/i, "");
  if (requestData.template === "fullstack" && (!workersSubdomain || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(workersSubdomain))) {
    throw new AppError(503, "DEPLOYMENT_UNAVAILABLE", "Cloudflare Workers subdomain is not configured");
  }
  const project = await ensurePagesProject(strict, pagesProject);
  const page = await uploadPages(strict, pagesProject, requestData.webFiles, requestData.releaseId);
  const url = `https://${project.subdomain ?? `${pagesProject}.pages.dev`}`;
  if (requestData.template === "frontend") {
    return { url, pagesProject, pagesDeploymentId: page.id };
  }
  const databaseId = requestData.databaseId ?? await ensureD1(strict, `atoms-app-${short}-db`);
  await applyMigrations(strict, databaseId, requestData.migrations);
  const worker = await deployWorker(env, requestData, workerName, databaseId, url);
  await enableWorkersDev(strict, workerName);
  return {
    url, apiUrl: `https://${workerName}.${workersSubdomain}.workers.dev`,
    pagesProject, pagesDeploymentId: page.id, workerName, workerDeploymentId: worker, databaseId,
  };
}

export const cloudflareDeploymentDriver: PrebuiltDeploymentDriver = {
  deploy: deployPrebuiltWithCloudflare,
  rollback: rollbackPrebuiltWithCloudflare,
};

export async function rollbackPrebuiltWithCloudflare(requestData: PrebuiltRollbackRequest, rawEnv: unknown): Promise<PrebuiltDeploymentResult> {
  const env = rawEnv as CloudflareDeployEnv;
  if (!env.CF_ACCOUNT_ID || !env.CF_DEPLOY_TOKEN) throw new AppError(503, "DEPLOYMENT_UNAVAILABLE", "Cloudflare deployment is not configured");
  const cfg = env as Required<Pick<CloudflareDeployEnv, "CF_ACCOUNT_ID" | "CF_DEPLOY_TOKEN">>;
  await request<unknown>(cfg.CF_DEPLOY_TOKEN, `/accounts/${cfg.CF_ACCOUNT_ID}/pages/projects/${encodeURIComponent(requestData.pagesProject)}/deployments/${encodeURIComponent(requestData.pagesDeploymentId)}/rollback`, { method: "POST" });
  if (requestData.template === "fullstack") {
    if (!requestData.workerName || !requestData.workerDeploymentId) throw new AppError(409, "RELEASE_INCOMPLETE", "target release has no Worker version");
    await request<unknown>(cfg.CF_DEPLOY_TOKEN, `/accounts/${cfg.CF_ACCOUNT_ID}/workers/scripts/${encodeURIComponent(requestData.workerName)}/deployments`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ strategy: "percentage", versions: [{ version_id: requestData.workerDeploymentId, percentage: 100 }] }),
    });
  }
  return {
    url: requestData.url, pagesProject: requestData.pagesProject, pagesDeploymentId: requestData.pagesDeploymentId,
    ...(requestData.workerName ? { workerName: requestData.workerName } : {}),
    ...(requestData.workerDeploymentId ? { workerDeploymentId: requestData.workerDeploymentId } : {}),
    ...(requestData.databaseId ? { databaseId: requestData.databaseId } : {}),
  };
}

export const __test = { pagesAssetHash, base64, resourcePrefix };
