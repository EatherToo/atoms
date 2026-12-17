// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { extractMeta, postProcess } from "@atoms/design-patch";
import { App } from "../app/app";
import { db } from "../store/dexie";
import { createProject } from "../store/projectStore";
import { appendMessage } from "../store/messageStore";
import { commitVersion } from "../store/versionStore";
import { useUiStore } from "../store/uiStore";

const HTML = postProcess(
  `<!doctype html><html><head><title>演示应用</title></head><body><h1 data-fid="title">你好</h1><button data-fid="go">开始</button></body></html>`,
).html;

beforeEach(async () => {
  await db.delete();
  await db.open();
  useUiStore.getState().reset();
  if (!("ResizeObserver" in globalThis)) {
    // minimal shim for radix/assistant-ui in jsdom
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function seed() {
  const project = await createProject({ name: "演示项目", accent: "#6C5CE7" });
  await commitVersion({ projectId: project.id, html: HTML, label: "生成", source: "generate", meta: extractMeta(HTML) });
  return project;
}

describe("Workspace smoke", () => {
  it("renders chat, preview iframe and tabs for a seeded project", async () => {
    const project = await seed();
    window.history.replaceState({}, "", `/p/${project.id}`);
    render(<App />);
    expect(await screen.findByText("演示项目")).toBeTruthy();
    await waitFor(() => expect(document.querySelector("iframe[title='应用预览']")).toBeTruthy());
    const iframe = document.querySelector("iframe[title='应用预览']") as HTMLIFrameElement;
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-modals allow-popups");
    expect(await screen.findByText("Preview")).toBeTruthy();
    expect(screen.getByText("Code")).toBeTruthy();
    expect(screen.getByLabelText("输入修改要求")).toBeTruthy();
    await waitFor(() => expect(iframe.getAttribute("srcdoc") ?? "").toContain("atoms-bridge"));
  });

  it("windows long chat histories and loads older messages on demand", async () => {
    const project = await seed();
    for (let index = 0; index < 60; index += 1) {
      await appendMessage({ projectId: project.id, role: "user", text: `历史消息 ${index}` });
    }
    window.history.replaceState({}, "", `/p/${project.id}`);
    render(<App />);
    const older = await screen.findByRole("button", { name: /显示更早的 20 条消息/ });
    expect(screen.queryByText("历史消息 0")).toBeNull();
    expect(screen.getByText("历史消息 59")).toBeTruthy();
    fireEvent.click(older);
    expect(await screen.findByText("历史消息 0")).toBeTruthy();
  });

  it("navigates back to the home page from the workspace top bar", async () => {
    const project = await seed();
    window.history.replaceState({}, "", `/p/${project.id}`);
    render(<App />);
    const home = await screen.findByLabelText("回到首页");
    fireEvent.click(home);
    expect(await screen.findByText("想法进来，应用出去。")).toBeTruthy();
  });
});
