// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { webcrypto } from "node:crypto";
import { buildProjectInBrowser, workerApiBase } from "./project-artifact";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("delegates cross-origin isolation to the browser build iframe", async () => {
  vi.stubEnv("VITE_VIVARI_ORIGIN", "http://localhost:5190");
  vi.stubGlobal("crypto", { randomUUID: () => "test-session" });
  const controller = new AbortController();
  const pending = buildProjectInBrowser({}, 1, undefined, controller.signal);
  const frame = document.querySelector("iframe");
  expect(frame?.getAttribute("allow")).toBe("cross-origin-isolated");
  expect(frame?.getAttribute("sandbox")).toContain("allow-same-origin");
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: "BUILD_CANCELLED" });
});

it("derives the stable workers.dev API origin from the publish service domain", async () => {
  vi.stubEnv("VITE_PUBLISH_URL", "https://atoms-publish.eathertoo.workers.dev");
  vi.stubGlobal("crypto", webcrypto);
  const short = createHash("sha256").update("prebuilt-project").digest("hex").slice(0, 20);
  expect(await workerApiBase("prebuilt-project"))
    .toBe(`https://atoms-app-${short}-api.eathertoo.workers.dev`);
  vi.stubEnv("VITE_PUBLISH_URL", "http://localhost:8787");
  expect(await workerApiBase("prebuilt-project")).toBeUndefined();
});
