import { beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "./uiStore";

beforeEach(() => {
  useUiStore.setState({
    currentProjectId: null,
    buildState: "idle",
    rightTab: "preview",
    activeModal: null,
    toasts: [],
  });
});

describe("build state machine", () => {
  it("starts idle", () => {
    expect(useUiStore.getState().buildState).toBe("idle");
  });

  it("runs and returns to idle", () => {
    useUiStore.getState().startBuild();
    expect(useUiStore.getState().buildState).toBe("running");

    useUiStore.getState().finishBuild("success");
    expect(useUiStore.getState().buildState).toBe("idle");
  });

  it("records the last outcome", () => {
    useUiStore.getState().startBuild();
    useUiStore.getState().finishBuild("error");
    expect(useUiStore.getState().lastOutcome).toBe("error");
  });

  it("refuses a second concurrent build", () => {
    useUiStore.getState().startBuild();
    expect(useUiStore.getState().startBuild()).toBe(false);
  });
});

describe("toasts", () => {
  it("adds and dismisses a toast", () => {
    useUiStore.getState().pushToast({ message: "已保存" });
    const toast = useUiStore.getState().toasts[0];
    expect(toast?.message).toBe("已保存");

    useUiStore.getState().dismissToast(toast!.id);
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  it("carries an optional action for undo", () => {
    useUiStore.getState().pushToast({ message: "已撤销", actionLabel: "撤销", onAction: () => {} });
    expect(useUiStore.getState().toasts[0]?.actionLabel).toBe("撤销");
  });
});

describe("modals", () => {
  it("opens and closes a modal", () => {
    useUiStore.getState().openModal("publish");
    expect(useUiStore.getState().activeModal).toBe("publish");

    useUiStore.getState().closeModal();
    expect(useUiStore.getState().activeModal).toBe(null);
  });
});
