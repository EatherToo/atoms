// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { DesignPanel } from "./design-panel";
import { useDesignStore } from "./use-design-session";

const STYLES = {
  color: "rgb(24, 24, 27)",
  bg: "rgba(0, 0, 0, 0)",
  fontSize: "16px",
  fontWeight: "600",
  radius: "8px",
  textAlign: "left",
  paddingX: 12,
  paddingY: 8,
};

function select(hasChildElements: boolean) {
  useDesignStore.getState().select({
    fid: "card",
    tag: "div",
    label: "卡片标题",
    rect: { x: 10, y: 10, w: 100, h: 30 },
    text: "卡片标题",
    styles: STYLES,
    hasChildElements,
  });
}

function Harness() {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  return (
    <div>
      <iframe ref={iframeRef} title="test-frame" />
      <div ref={wrapperRef}>
        <DesignPanel
          projectId="p1"
          accent="#6C5CE7"
          versionHtml="<html></html>"
          iframeRef={iframeRef}
          wrapperRef={wrapperRef}
        />
      </div>
    </div>
  );
}

afterEach(() => {
  cleanup();
  useDesignStore.getState().reset();
});

describe("DesignPanel", () => {
  it("disables the text tab for elements with child elements", () => {
    useDesignStore.getState().setOn(true);
    render(<Harness />);
    act(() => select(true));
    const input = screen.getByLabelText("文案") as HTMLTextAreaElement;
    expect(input.disabled).toBe(true);
    expect(screen.getByText("该元素包含子元素，请用 AI 修改")).toBeTruthy();
  });

  it("shows L2 loading state disabled and surfaces inline errors with retry", () => {
    useDesignStore.getState().setOn(true);
    render(<Harness />);
    act(() => {
      select(false);
      useDesignStore.getState().setPanelTab("ai");
      useDesignStore.getState().setL2({ status: "loading", instruction: "改成下拉选择" });
    });
    const loading = screen.getByRole("button", { name: "修改中…" }) as HTMLButtonElement;
    expect(loading.disabled).toBe(true);

    act(() => {
      useDesignStore.getState().setL2({ status: "error", error: "目标元素丢失", instruction: "改成下拉选择" });
    });
    expect(screen.getByText("目标元素丢失")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
    const retry = screen.getByRole("button", { name: "让 Agent 修改" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
  });

  it("shows the three tabs and design tokens panel", () => {
    useDesignStore.getState().setOn(true);
    render(<Harness />);
    act(() => select(false));
    expect(screen.getByRole("tab", { name: "文案" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "样式" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "✧ AI 修改" })).toBeTruthy();
    act(() => useDesignStore.getState().setPanelTab("style"));
    expect(screen.getByLabelText("主题主色")).toBeTruthy();
    expect(screen.getByLabelText("文字色")).toBeTruthy();
    expect(screen.getByLabelText("背景色")).toBeTruthy();
    expect(screen.getByLabelText("增大字号")).toBeTruthy();
    expect(screen.getByLabelText("对齐 center")).toBeTruthy();
  });
});
