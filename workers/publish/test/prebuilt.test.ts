import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/index";
import { STUDIO_ORIGIN, call, jsonBody, makeEnv, publishHeaders } from "../test-utils/harness";

const slug = "prebuilt-site";
const projectId = "prebuilt-project";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const file = (path: string, value: string) => ({
  path, contentBase64: Buffer.from(value).toString("base64"),
  size: Buffer.byteLength(value), sha256: hash(value),
});
const sql = "CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL);";
const artifact = (template: "frontend" | "fullstack" = "frontend") => ({
  projectId, slug, template, sourceRevision: 3, sourceHash: "a".repeat(64), expectedGeneration: 0,
  webFiles: [file("index.html", "<h1>hello</h1>"), file("assets/app.js", "console.log('hi')")],
  ...(template === "fullstack" ? {
    worker: file("worker.js", "export default { fetch() { return new Response('ok'); } }"),
    migrations: [{ id: "0001_tasks", sql, sha256: hash(sql), size: Buffer.byteLength(sql) }],
  } : {}),
});
const result = {
  url: "https://prebuilt-site.apps.example", pagesProject: "pages-project",
  pagesDeploymentId: "pages-deployment", workerName: "worker-name", workerDeploymentId: "worker-version", databaseId: "db-id",
};
function setup(driver = { deploy: vi.fn(async () => result) }) {
  const { env, db } = makeEnv();
  const app = createApp({ deployer: driver } as never);
  const request = (path: string, body: unknown, headers: Record<string, string> = {}, idempotencyKey = "publish-1") =>
    app.request(`https://publish.example${path}`, {
      method: "POST", headers: { ...publishHeaders(headers), "content-type": "application/json", "idempotency-key": idempotencyKey },
      body: JSON.stringify(body),
    }, env as never);
  return { env, db, driver, request };
}

it("allows the Idempotency-Key request header in the prebuilt release CORS preflight", async () => {
  const { env } = makeEnv();
  const response = await call(env, "/v1/prebuilt/releases", {
    method: "OPTIONS", origin: STUDIO_ORIGIN,
    headers: { "access-control-request-method": "POST", "access-control-request-headers": "content-type,idempotency-key,x-atoms-publish-key" },
  });
  expect(response.status).toBe(204);
  expect(response.headers.get("access-control-allow-origin")).toBe(STUDIO_ORIGIN);
  expect(response.headers.get("access-control-allow-headers")).toContain("idempotency-key");
});

it("deploys browser-built artifacts and advances generation only after the driver succeeds", async () => {
  const { request, driver } = setup();
  const response = await request("/v1/prebuilt/releases", artifact("fullstack"));
  expect(response.status).toBe(201);
  const { data } = await jsonBody(response);
  expect(data).toMatchObject({status:"published",slug,sourceRevision:3,generation:1,url:result.url});
  expect(data.ownerToken).toMatch(/^[a-f0-9]{64}$/);
  expect(driver.deploy).toHaveBeenCalledOnce();
  const sent = driver.deploy.mock.calls[0]![0];
  expect(sent.webFiles.map((item: {path:string}) => item.path)).toEqual(["index.html", "assets/app.js"]);
  expect(sent.worker.path).toBe("worker.js");
});

it("requires both publish key and ownership for an existing site", async () => {
  const { request } = setup();
  const first = await request("/v1/prebuilt/releases", artifact());
  expect(first.status).toBe(201);
  const owner = (await jsonBody(first)).data.ownerToken;
  expect((await request("/v1/prebuilt/releases", {...artifact(), expectedGeneration:1}, {"x-atoms-owner-token":"bad"}, "publish-2")).status).toBe(403);
  expect((await request("/v1/prebuilt/releases", {...artifact(), expectedGeneration:1}, {"x-atoms-owner-token":owner}, "publish-2")).status).toBe(201);
});

it("rejects tampered or path-traversing artifacts before calling the driver", async () => {
  const { request, driver } = setup();
  const tampered = {...artifact(), webFiles:[file("index.html","good"), {...file("assets/app.js","good"),sha256:"0".repeat(64)}]};
  expect((await request("/v1/prebuilt/releases", tampered)).status).toBe(422);
  const traversal = {...artifact(), webFiles:[file("../outside.txt","bad")]};
  expect((await request("/v1/prebuilt/releases", traversal)).status).toBe(422);
  expect(driver.deploy).not.toHaveBeenCalled();
});

it("does not activate a new site when the deployment driver fails", async () => {
  const driver = { deploy: vi.fn(async () => { throw new Error("provider unavailable"); }) };
  const { request, db } = setup(driver);
  expect((await request("/v1/prebuilt/releases", artifact())).status).toBe(503);
  expect(await db.prepare("SELECT * FROM prebuilt_sites WHERE slug=?").bind(slug).first()).toBeNull();
});

it("replays a successful publish from the idempotency key without calling the driver twice", async () => {
  const { request, driver } = setup();
  const first = await request("/v1/prebuilt/releases", artifact());
  expect(first.status).toBe(201);
  const owner = (await jsonBody(first)).data.ownerToken;
  expect((await request("/v1/prebuilt/releases", artifact(), {"x-atoms-owner-token":owner})).status).toBe(201);
  expect(driver.deploy).toHaveBeenCalledOnce();
});

it("rolls back to a prior release after ownership and generation checks", async () => {
  const rollback = vi.fn(async () => result);
  const driver = {deploy: vi.fn(async () => result), rollback};
  const {request, db} = setup(driver);
  const first = await jsonBody(await request("/v1/prebuilt/releases", artifact(), {}, "publish-1"));
  const owner = { "x-atoms-owner-token": first.data.ownerToken as string };
  expect((await request("/v1/prebuilt/releases", {...artifact(), expectedGeneration:1}, owner, "publish-2")).status).toBe(201);
  expect((await request(`/v1/prebuilt/sites/${slug}/rollback`, {releaseId:first.data.releaseId, expectedGeneration:2}, {"x-atoms-owner-token":"wrong"})).status).toBe(403);
  const restored = await request(`/v1/prebuilt/sites/${slug}/rollback`, {releaseId:first.data.releaseId, expectedGeneration:2}, owner);
  expect(restored.status).toBe(200);
  expect(await jsonBody(restored)).toMatchObject({data:{releaseId:first.data.releaseId, version:3, url:result.url}});
  expect(rollback).toHaveBeenCalledOnce();
  expect(await db.prepare("SELECT generation,active_release_id FROM prebuilt_sites WHERE slug=?").bind(slug).first()).toMatchObject({generation:3, active_release_id:first.data.releaseId});
});
