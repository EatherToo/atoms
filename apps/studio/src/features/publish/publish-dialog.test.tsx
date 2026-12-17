// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { extractMeta, postProcess } from "@atoms/design-patch";
import { PublishDialog } from "./publish-dialog";
import { db } from "../../store/dexie";
import { createProject, getProject } from "../../store/projectStore";
import { commitVersion } from "../../store/versionStore";
import { readPublishKey, writePublishKey, writeSetting } from "../../store/settingsStore";
import { clearConsole, pushConsoleEntry, useConsoleStore } from "../../bridge/consoleStore";
import type { Project } from "../../store/types";

const HTML = postProcess(
  `<!doctype html><html><head><title>演示应用</title></head><body><h1 data-fid="title">你好</h1></body></html>`,
).html;

function mockFetch(payload: unknown, status = 200) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } }),
  );
}

async function seed(): Promise<Project> {
  const project = await createProject({ name: "p", accent: "#6C5CE7" });
  await commitVersion({
    projectId: project.id,
    html: HTML,
    label: "生成",
    source: "generate",
    meta: extractMeta(HTML),
  });
  return (await getProject(project.id))!;
}

beforeEach(async () => {
  await db.projects.clear();
  await db.versions.clear();
  await db.settings.clear();
  await db.appData.clear();
  useConsoleStore.getState().clearAll();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PublishDialog", () => {
  it("lists blocking checks and disables Publish when there are console errors", async () => {
    const project = await seed();
    mockFetch({ ok: true, data: { available: true } });
    await writePublishKey("secret-publish-key");
    pushConsoleEntry(project.id, project.draftVersion, "error", "渲染失败 boom");
    render(<PublishDialog open onOpenChange={() => {}} project={project} />);

    await waitFor(() => expect(screen.getByText("当前版本 Console 错误数 = 0")).toBeTruthy());
    expect(screen.getByText("渲染失败 boom")).toBeTruthy();
    const button = screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(true));
  });

  it("requires a publish key on first publish", async () => {
    const project = await seed();
    mockFetch({ ok: true, data: { available: true } });
    render(<PublishDialog open onOpenChange={() => {}} project={project} />);
    expect(await screen.findByLabelText("发布许可码")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("可以使用")).toBeTruthy());
    expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a slug conflict and keeps publishing disabled", async () => {
    const project = await seed();
    await writePublishKey("secret-publish-key");
    mockFetch({ ok: true, data: { available: false, reason: "SLUG_TAKEN" } });
    render(<PublishDialog open onOpenChange={() => {}} project={project} />);
    await waitFor(() => expect(screen.getByText("该地址已被占用")).toBeTruthy());
    expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the saved publish key masked and lets the user replace it", async () => {
    const project = await seed();
    await writePublishKey("old-publish-secret");
    mockFetch({ ok: true, data: { available: true } });
    render(<PublishDialog open onOpenChange={() => {}} project={project} />);

    expect(await screen.findByText("已保存发布许可码")).toBeTruthy();
    expect(screen.queryByText("old-publish-secret")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "更换" }));
    const input = (await screen.findByLabelText("发布许可码")) as HTMLInputElement;
    expect(input.value).toBe("");
    fireEvent.change(input, { target: { value: "new-publish-secret" } });
    fireEvent.blur(input);
    await waitFor(async () => expect(await readPublishKey()).toBe("new-publish-secret"));
    await waitFor(() => expect(screen.getByText("已保存发布许可码")).toBeTruthy());
  });

  it("closes on Escape via Radix dialog", async () => {
    const project = await seed();
    mockFetch({ ok: true, data: { available: true } });
    const onOpenChange = vi.fn();
    render(<PublishDialog open onOpenChange={onOpenChange} project={project} />);
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
