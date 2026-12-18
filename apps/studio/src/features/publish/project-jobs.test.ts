import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getProject, createProject } from "../../store/projectStore";
import { commitProjectSnapshot } from "../../store/project-snapshot";
import { writePublishKey } from "../../store/settingsStore";
import { AtomsError } from "../../lib/errors";
import { bytesToBase64 } from "./project-artifact";
import { publishSnapshot } from "./project-jobs";

let projectId: string;
const files = { "packages/web/index.html": "hello" };
const bytes = (value: string) => new TextEncoder().encode(value);
const built = async () => ({
  template: "fullstack" as const,
  webFiles: [{ path: "index.html", bytes: bytes("<h1>hello</h1>"), size: 14, sha256: "a".repeat(64) }],
  worker: { path: "worker.js", bytes: bytes("export default {}"), size: 16, sha256: "b".repeat(64) },
  migrations: [{ id: "0001_tasks", sql: "CREATE TABLE tasks (id TEXT);", sha256: "c".repeat(64), size: 28 }],
});
const response = {
  releaseId: "rel-1", jobId: "rel-1", status: "published", slug: "demo", sourceRevision: 1,
  generation: 1, version: 1, url: "https://demo-app.pages.dev", ownerToken: "owner",
};
beforeEach(async () => {
  vi.stubEnv("VITE_PUBLISH_URL", "https://atoms-publish.eathertoo.workers.dev");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, data: response })).mockName("fetch"));
  projectId = (await createProject({ name: "Test", accent: "" })).id;
  await writePublishKey("permit");
  await commitProjectSnapshot({ projectId, template: "fullstack", files, baseRevision: 0 });
});
afterEach(() => vi.unstubAllEnvs());

it("builds in the browser then sends only prebuilt artifacts, not source, to the prebuilt release endpoint", async () => {
  const build = vi.fn(async (..._args: unknown[]) => built());
  await publishSnapshot(projectId, 1, "demo", { buildArtifact: build as never });
  const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
  expect(build).toHaveBeenCalledOnce();
  expect(build.mock.calls[0]![4]).toMatch(/^https:\/\/atoms-app-[a-f0-9]{20}-api\.eathertoo\.workers\.dev$/);
  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(new URL(url).pathname).toBe("/v1/prebuilt/releases");
  const body = JSON.parse(String(init.body));
  expect(body).toMatchObject({ template: "fullstack", sourceRevision: 1, expectedGeneration: 0 });
  expect(body.webFiles[0]).toMatchObject({ path: "index.html", contentBase64: bytesToBase64(bytes("<h1>hello</h1>")) });
  expect(body.worker).toMatchObject({ path: "worker.js" });
  expect(body.migrations[0].id).toBe("0001_tasks");
  expect(body).not.toHaveProperty("source");
  expect(JSON.stringify(body)).not.toContain("hello\" }");
  expect(await getProject(projectId)).toMatchObject({
    ownerToken: "owner", publishedSlug: "demo", publishedVersion: 1,
    hostedRelease: { generation: 1, url: "https://demo-app.pages.dev", releaseId: "rel-1" },
  });
});

it("does not upload or advance the online release when the browser production build fails", async () => {
  const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
  await expect(publishSnapshot(projectId, 1, "demo", {
    buildArtifact: vi.fn(async () => { throw new AtomsError("BUILD_FAILED", "browser build failed"); }) as never,
  })).rejects.toMatchObject({ code: "BUILD_FAILED" });
  expect(fetchMock).not.toHaveBeenCalled();
  expect((await getProject(projectId))?.publishedVersion).toBeUndefined();
});
