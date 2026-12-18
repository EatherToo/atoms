// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "../app/app";
import { db } from "../store/dexie";
import { createProject } from "../store/projectStore";
import { commitProjectSnapshot, getProjectSnapshot } from "../store/project-snapshot";
import { useUiStore } from "../store/uiStore";

beforeEach(async () => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  await db.delete();
  await db.open();
  useUiStore.getState().reset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(full = false) {
  const { id } = await createProject({ name: "任务清单", accent: "#6C5CE7" });
  for (const baseRevision of [0, 1]) {
    await commitProjectSnapshot({ projectId: id, template: "fullstack", baseRevision,
      files: { "packages/web/src/App.tsx": `const title = ${baseRevision};`, "packages/api/src/app.ts": "const app = 42;" },
      label: baseRevision ? "修改任务" : "初始清单" });
  }
  window.history.replaceState({}, "", `/p/${id}${full ? "/preview" : ""}`);
  render(<App />);
  await screen.findByText("任务清单", { selector: "header span" });
  return id;
}

it("shows the active Vivari revision and enables publishing even without an HTML draft", async () => {
  await mount();
  expect(await screen.findByTitle("应用预览 v2")).toBeTruthy();
  const button = screen.getByRole("button", { name: "Publish" });
  expect(button.hasAttribute("disabled")).toBe(false);
  fireEvent.click(button);
  expect(useUiStore.getState().activeModal).toBe("publish");
});

it("switches files and downloads the whole workspace as ZIP", async () => {
  const blobs: Blob[] = [];
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL(blob: Blob) { blobs.push(blob); return "blob:source"; }
    static revokeObjectURL() {}
  });
  let downloaded = "";
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloaded = this.download;
  });
  await mount();
  fireEvent.click(screen.getByText("Code"));
  fireEvent.click(await screen.findByRole("button", { name: "packages/api/src/app.ts" }));
  expect(document.querySelector("pre code")?.textContent).toContain("const app = 42;");
  fireEvent.click(screen.getByRole("button", { name: "导出工程 ZIP" }));
  expect(blobs[0]?.type).toBe("application/zip");
  expect(downloaded).toBe("任务清单-v2.zip");
});

it("restores a source revision as a new draft through keyboard-accessible history", async () => {
  const id = await mount();
  fireEvent.keyDown(screen.getByLabelText("版本历史"), { key: "ArrowDown" });
  fireEvent.click(await screen.findByText("初始清单"));
  await waitFor(async () => expect((await getProjectSnapshot(id))?.revision).toBe(3));
  expect((await getProjectSnapshot(id))?.files["packages/web/src/App.tsx"]).toBe("const title = 0;");
  expect(await screen.findByTitle("应用预览 v3")).toBeTruthy();
});

it("opens and restarts the same source version in a standalone preview", async () => {
  await mount(true);
  const first = await screen.findByTitle("应用预览 v2");
  fireEvent.click(screen.getByLabelText("刷新预览"));
  expect(screen.getByTitle("应用预览 v2")).not.toBe(first);
  expect(screen.queryByTitle("应用预览")).toBeNull();
});

it("shows the pure frontend starter template before the first source revision exists", async () => {
  const { id } = await createProject({ name: "未命名应用", accent: "#6C5CE7" });
  window.history.replaceState({}, "", `/p/${id}`);
  render(<App />);
  expect(await screen.findByTitle("应用预览 v0", {}, { timeout: 5000 })).toBeTruthy();
  expect(screen.queryByText("还没有可预览的页面")).toBeNull();
});
