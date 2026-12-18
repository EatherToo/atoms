import { afterEach, expect, it, vi } from "vitest";
import { deployPrebuiltWithCloudflare, rollbackPrebuiltWithCloudflare, __test } from "../src/lib/cloudflare-deploy";
import { requestFixture } from "./prebuilt-fixtures";

const env = { CF_ACCOUNT_ID:"acct", CF_DEPLOY_TOKEN:"secret-token", CF_WORKERS_SUBDOMAIN:"acct-sub" };
const json = (result: unknown, status = 200) => Response.json({success:status < 400,result}, {status});
afterEach(() => vi.unstubAllGlobals());

it("hashes Pages assets with the BLAKE3 of base64 content and extension", () => {
  const file = {path:"index.html",bytes:new TextEncoder().encode("<h1>hi</h1>"),sha256:"",size:0};
  expect(__test.pagesAssetHash(file)).toMatch(/^[a-f0-9]{32}$/);
  expect(__test.pagesAssetHash({...file,path:"index.css"})).not.toBe(__test.pagesAssetHash(file));
});

it("uploads prebuilt static files and a Worker with an isolated D1 without invoking any build API", async () => {
  const calls: {url:string;method:string;body?:unknown;auth:string|null}[] = [];
  let pagesCreated = false;
  let pagesName = "";
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input)); const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    calls.push({url:url.pathname,method,body:init.body,auth:headers.get("authorization")});
    const path = url.pathname;
    if (path === "/client/v4/accounts/acct/pages/projects" && method === "POST") { pagesCreated = true; const body=JSON.parse(String(init.body)); pagesName=body.name; return json({name:body.name,subdomain:`${body.name}.pages.dev`}); }
    if (/\/pages\/projects\/atoms-app-[a-f0-9]{20}$/.test(path) && method === "GET") return pagesCreated ? json({name:pagesName,subdomain:`${pagesName}.pages.dev`}) : json(null,404);
    if (path.endsWith("/upload-token")) return json({jwt:"upload-jwt"});
    if (path === "/client/v4/pages/assets/check-missing") return json(JSON.parse(String(init.body)).hashes);
    if (path === "/client/v4/pages/assets/upload" || path === "/client/v4/pages/assets/upsert-hashes") return json({});
    if (path.includes("/deployments") && method === "POST") return json({id:"pages-deployment-1"});
    if (path.endsWith("/d1/database") && method === "GET") return json([]);
    if (path.endsWith("/d1/database") && method === "POST") return json({uuid:"database-1"});
    if (path.includes("/d1/database/") && path.endsWith("/query")) {
      const sql = JSON.parse(String(init.body)).sql;
      return json([{results:sql.startsWith("SELECT") ? [] : undefined}]);
    }
    if (path.includes("/workers/scripts/") && method === "PUT") return json({id:"worker-deployment-1"});
    if (path.includes("/workers/scripts/") && path.endsWith("/subdomain") && method === "POST") return json({enabled:true});
    if (path.includes("/workers/scripts/") && path.endsWith("/deployments") && method === "GET") return json({deployments:[{versions:[{version_id:"worker-version-1"}]}]});
    return json(null,500);
  });
  vi.stubGlobal("fetch", fetchMock);
  const result = await deployPrebuiltWithCloudflare(requestFixture(), env);
  expect(result).toMatchObject({url:expect.stringMatching(/^https:\/\/atoms-app-[a-f0-9]{20}\.pages\.dev$/),workerName:expect.stringMatching(/-api$/),apiUrl:expect.stringMatching(/^https:\/\/atoms-app-[a-f0-9]{20}-api\.acct-sub\.workers\.dev$/),databaseId:"database-1",workerDeploymentId:"worker-version-1"});
  expect(calls.some(call => call.url.endsWith("/workers/scripts/"+result.workerName) && call.method === "PUT")).toBe(true);
  const workerUpload = calls.find(call => call.url.endsWith("/workers/scripts/"+result.workerName) && call.method === "PUT");
  const metadata = JSON.parse(String((workerUpload!.body as FormData).get("metadata")));
  expect(metadata.bindings).toContainEqual({type:"plain_text",name:"APP_ORIGIN",text:result.url});
  expect(calls.some(call => call.url.endsWith("/workers/scripts/"+result.workerName+"/subdomain") && call.method === "POST")).toBe(true);
  expect(calls.some(call => call.url.includes("/domains") || call.url.endsWith("/workers/routes") || call.url.startsWith("/client/v4/zones/"))).toBe(false);
  expect(calls.some(call => call.url.includes("build") || call.url.includes("deployments/git"))).toBe(false);
  const uploads = calls.filter(call => call.url.endsWith("/pages/assets/upload"));
  expect(uploads.length).toBeGreaterThan(0);
  expect(uploads.every(call => call.auth === "Bearer upload-jwt")).toBe(true);
  const deployment = calls.find(call => call.url.endsWith("/deployments") && call.method === "POST");
  expect(deployment?.body).toBeInstanceOf(FormData);
  expect((deployment!.body as FormData).has("manifest")).toBe(true);
  expect(calls.some(call => String(call.url).includes("secret-token"))).toBe(false);
});

it("rolls a fullstack site back with Pages rollback and a specific Worker version deployment", async () => {
  const calls: {url:string;method:string;body?:unknown}[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({url:new URL(String(input)).pathname,method:init.method ?? "GET",body:init.body});
    return json({});
  }));
  const result = await rollbackPrebuiltWithCloudflare({
    releaseId:"old-release",projectId:"p",slug:"prebuilt-site",template:"fullstack",generation:3,
    url:"https://prebuilt-site.example",pagesProject:"pages-project",pagesDeploymentId:"pages-old",
    workerName:"worker-name",workerDeploymentId:"worker-version-old",databaseId:"database-1",
  }, env);
  expect(result).toMatchObject({url:"https://prebuilt-site.example",pagesDeploymentId:"pages-old",workerDeploymentId:"worker-version-old"});
  expect(calls[0]).toMatchObject({method:"POST"});
  expect(calls[0]!.url).toContain("/pages/projects/pages-project/deployments/pages-old/rollback");
  expect(calls[1]).toMatchObject({method:"POST",url:"/client/v4/accounts/acct/workers/scripts/worker-name/deployments"});
  expect(JSON.parse(String(calls[1]!.body))).toMatchObject({strategy:"percentage",versions:[{version_id:"worker-version-old",percentage:100}]});
});
