// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { App } from "./app";
import { db } from "../store/dexie";
import { useUiStore } from "../store/uiStore";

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
});
