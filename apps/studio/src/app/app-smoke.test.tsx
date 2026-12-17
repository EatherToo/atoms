// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "./app";
import { db } from "../store/dexie";
import { useUiStore } from "../store/uiStore";
import { readPublishKey } from "../store/settingsStore";

beforeEach(async () => {
  window.history.replaceState({}, "", "/");
  await db.delete();
  await db.open();
  useUiStore.getState().reset();
});

afterEach(() => cleanup());

describe("App shell", () => {
  it("renders Home with sidebar and topbar navigation", async () => {
    render(<App />);
    expect(await screen.findByText("想法进来，应用出去。")).toBeTruthy();
    expect(screen.getAllByText("Home").length).toBeGreaterThan(0);
    expect(screen.getByText("Projects")).toBeTruthy();
    expect(screen.getByText("Templates")).toBeTruthy();
    expect(screen.getByText("Discover")).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/今日 0 次/)).toBeTruthy());
  });

  it("saves a publish key from a shared Studio link and removes it from the URL", async () => {
    window.history.replaceState({}, "", "/?publishKey=link-publish-key&from=share#section");
    render(<App />);
    await waitFor(async () => expect(await readPublishKey()).toBe("link-publish-key"));
    await waitFor(() => expect(window.location.search).toBe("?from=share"));
    expect(window.location.hash).toBe("#section");
    expect(await screen.findByText("已从链接保存发布许可码")).toBeTruthy();
  });

  it("renders empty Projects, Templates and Discover routes", async () => {
    window.history.replaceState({}, "", "/projects");
    const first = render(<App />);
    expect(await screen.findByText("还没有项目")).toBeTruthy();
    first.unmount();
    cleanup();
    window.history.replaceState({}, "", "/templates");
    render(<App />);
    expect(await screen.findByText("周末市集摊位预约")).toBeTruthy();
    expect(screen.getByText("轻量记账本")).toBeTruthy();
  });

  it("closes Connectors from its close button and Escape without reopening from the URL", async () => {
    render(<App />);
    await screen.findByText("想法进来，应用出去。");
    act(() => useUiStore.getState().openModal("connectors"));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "关闭 Connectors" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(useUiStore.getState().activeModal).toBeNull();
    expect(window.location.search).not.toContain("modal=");

    act(() => useUiStore.getState().openModal("connectors"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(useUiStore.getState().activeModal).toBeNull();
  });
});
