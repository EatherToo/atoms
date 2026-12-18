// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { ProjectPreview } from "./ProjectPreview";
import { PreviewProgress } from "./preview-progress";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("shows staged loading progress without exposing the underlying runtime name", () => {
  const { container, rerender } = render(<PreviewProgress stage="installing" />);
  expect(screen.getByRole("status").textContent).toBe("正在安装项目依赖");
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("55");
  expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe("正在安装项目依赖");
  expect(screen.queryByText("正在准备你的应用")).toBeTruthy();
  expect(container.innerHTML.toLowerCase()).not.toContain("vivari");

  rerender(<PreviewProgress stage="starting" />);
  expect(screen.getByRole("status").textContent).toBe("正在启动应用");
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("86");
  expect(screen.getByText("正在启动应用").getAttribute("aria-live")).toBe("polite");
});

it("uses user-facing preview errors with no internal runtime name", async () => {
  vi.stubEnv("VITE_VIVARI_ORIGIN", "");
  const { container } = render(<ProjectPreview files={{}} projectId="project" revision={1} />);
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  expect(screen.getByRole("alert").textContent).toContain("预览服务尚未配置");
  expect(container.innerHTML.toLowerCase()).not.toContain("vivari");
});

it("ticks the elapsed time every second and shows an estimated completion time", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 0, 1, 10, 0, 0));
  const { container } = render(<PreviewProgress stage="booting" />);
  expect(screen.getByRole("timer").textContent).toContain("00:00");
  expect(container.textContent).toContain("预计还需约 22 秒");
  expect(container.textContent).toContain("预计 10:00:22 完成");

  act(() => vi.advanceTimersByTime(3000));
  expect(screen.getByRole("timer").textContent).toContain("00:03");
  expect(container.textContent).toContain("预计还需约 19 秒");
  expect(container.textContent).toContain("预计 10:00:22 完成");
});

it("uses a longer estimate for a cold dependency install", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 0, 1, 10, 0, 0));
  const { container } = render(<PreviewProgress stage="installing" />);
  expect(container.textContent).toContain("预计还需约 68 秒");
});
