import { createHash } from "node:crypto";
import type { PrebuiltDeploymentRequest } from "../src/lib/prebuilt-deployment";

export function requestFixture(): PrebuiltDeploymentRequest {
  const file = (path: string, value: string) => ({
    path,
    bytes: new TextEncoder().encode(value),
    size: new TextEncoder().encode(value).byteLength,
    sha256: createHash("sha256").update(value).digest("hex"),
  });
  const sql = "CREATE TABLE tasks (id TEXT PRIMARY KEY);";
  return {
    releaseId: "release-1", projectId: "prebuilt-project", slug: "prebuilt-site", template: "fullstack",
    generation: 1, title: "Demo",
    webFiles: [file("index.html","<h1>hello</h1>"), file("assets/app.js","console.log('hi')")],
    worker: file("worker.js","export default { fetch() { return new Response('ok'); } }"),
    migrations: [{id:"0001_tasks",sql,sha256:createHash("sha256").update(sql).digest("hex"),size:Buffer.byteLength(sql)}],
  };
}
