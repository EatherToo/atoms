// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { HomePage } from "./home-page";
import { db } from "../store/dexie";
import { clearModelConfig, writeModelConfig } from "../store/settingsStore";
import { listProjects } from "../store/projectStore";
import { useUiStore } from "../store/uiStore";
import { takePendingPrompt } from "../features/workspace/run-controller";

const MODEL = {
  connectorId: "model.openai-compatible" as const,
  protocol: "openai-chat" as const,
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-test-secret-value",
  model: "test-model",
  updatedAt: "2026-01-01T00:00:00.000Z",
  verified: true,
};

function renderHome() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/p/:projectId" element={<div>WORKSPACE</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.settings.clear();
  await db.projects.clear();
  useUiStore.getState().reset();
});

afterEach(() => {
  cleanup();
});

describe("HomePage composer", () => {
  it("creates a project on Enter and hands the prompt to the workspace", async () => {
    await writeModelConfig(MODEL);
    renderHome();
    const area = (await screen.findByLabelText("描述你想生成的应用")) as HTMLTextAreaElement;
    await waitFor(() => expect(screen.queryByText(/已连接 test-model/)).not.toBeNull());
    fireEvent.change(area, { target: { value: "做一个周末市集摊位预约页" } });
    fireEvent.keyDown(area, { key: "Enter" });
    await waitFor(() => expect(screen.getByText("WORKSPACE")).toBeTruthy());
    const projects = await listProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0]?.name).toBe("做一个周末市集摊位预约页");
    expect(takePendingPrompt(projects[0]!.id)).toEqual({ text: "做一个周末市集摊位预约页", mode: "build" });
  });

  it("does not send on Shift+Enter and respects IME composition", async () => {
    await writeModelConfig(MODEL);
    renderHome();
    const area = (await screen.findByLabelText("描述你想生成的应用")) as HTMLTextAreaElement;
    await waitFor(() => expect(screen.queryByText(/已连接 test-model/)).not.toBeNull());
    fireEvent.change(area, { target: { value: "测试输入" } });
    fireEvent.keyDown(area, { key: "Enter", shiftKey: true });
    fireEvent.compositionStart(area);
    fireEvent.keyDown(area, { key: "Enter" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await listProjects()).toHaveLength(0);
    fireEvent.compositionEnd(area);
    fireEvent.keyDown(area, { key: "Enter" });
    await waitFor(() => expect(screen.getByText("WORKSPACE")).toBeTruthy());
    expect(await listProjects()).toHaveLength(1);
  });

  it("disables send for an empty prompt and opens model settings when no model is configured", async () => {
    await clearModelConfig();
    renderHome();
    const area = (await screen.findByLabelText("描述你想生成的应用")) as HTMLTextAreaElement;
    const send = screen.getByLabelText("发送") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(area, { target: { value: "一个预约页" } });
    expect(send.disabled).toBe(false);
    await waitFor(() => expect(screen.queryByText("连接模型服务（填写 API URL 与 Key）")).not.toBeNull());
    fireEvent.click(send);
    await waitFor(() => expect(useUiStore.getState().activeModal).toBe("model"));
    expect(await listProjects()).toHaveLength(0);
  });

  it("accepts a reference image and hands it to the first workspace run", async () => {
    await writeModelConfig(MODEL);
    const { container } = renderHome();
    const area = await screen.findByLabelText("描述你想生成的应用");
    await waitFor(() => expect(screen.queryByText(/已连接 test-model/)).not.toBeNull());
    const file = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "ref.png", { type: "image/png" });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [file] });
    fireEvent.change(input);
    expect(await screen.findByAltText("待发送图片 1")).toBeTruthy();
    const send = screen.getByLabelText("发送") as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByText("WORKSPACE")).toBeTruthy());
    const projects = await listProjects();
    const pending = takePendingPrompt(projects[0]!.id);
    expect(pending?.images).toHaveLength(1);
    expect(pending?.images?.[0]?.mime).toBe("image/png");
    expect(pending?.images?.[0]?.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(area).toBeTruthy();
  });

  it("fills the composer from quick chips without sending", async () => {
    await writeModelConfig(MODEL);
    renderHome();
    const chip = await screen.findByText("预约表单");
    fireEvent.click(chip);
    const area = screen.getByLabelText("描述你想生成的应用") as HTMLTextAreaElement;
    expect(area.value).toContain("周末市集摊位预约页");
    expect(await listProjects()).toHaveLength(0);
  });
});
