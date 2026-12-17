// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as Dialog from "@radix-ui/react-dialog";
import { db } from "../../store/dexie";
import { ModelConfigContent } from "./model-dialog";

function renderModelDialog() {
  return render(
    <Dialog.Root open>
      <Dialog.Content aria-describedby={undefined}>
        <ModelConfigContent />
      </Dialog.Content>
    </Dialog.Root>,
  );
}

beforeEach(async () => {
  await db.settings.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ModelConfigContent model auto-fetch", () => {
  it("loads models after Base URL and API Key are filled and selects the first one", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    renderModelDialog();
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://api.deepseek.com" } });
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-test-key" } });

    await waitFor(
      () => expect((screen.getByLabelText("模型") as HTMLInputElement).value).toBe("deepseek-chat"),
      { timeout: 2500 },
    );
    expect(screen.getByText(/已自动获取 2 个模型/)).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toBe("https://api.deepseek.com/models");
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
      method: "GET",
      headers: expect.objectContaining({ Authorization: "Bearer sk-test-key" }),
    });
  });

  it("shows a readable error and keeps manual model entry available when /models fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } }),
    );
    renderModelDialog();
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://example.com/v1" } });
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-test-key" } });
    await waitFor(() => expect(screen.getByText(/获取模型失败/)).toBeTruthy(), { timeout: 2500 });
    expect(screen.getByText(/手动填写模型名称/)).toBeTruthy();
    const input = screen.getByLabelText("模型") as HTMLInputElement;
    expect(input.disabled).toBe(false);
    fireEvent.change(input, { target: { value: "my-custom-model" } });
    expect(input.value).toBe("my-custom-model");
  });
});
