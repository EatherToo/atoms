import { expect, test, type Page, type Route } from "@playwright/test";

const MOCK_ORIGIN = "https://mock-llm.test";
const MODEL_ID = "mock-chat";

const FULL_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>模拟周末市集</title></head>
<body>
  <main>
    <h1 data-fid="title">模拟周末市集</h1>
    <button data-fid="book" type="button">立即预约</button>
  </main>
</body>
</html>`;

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers":
    "authorization, content-type, accept, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access",
};

function sse(events: unknown[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
}

function textChunks(content: string, finishReason: string | null): unknown[] {
  const events: unknown[] = [];
  const size = 256;
  for (let index = 0; index < content.length; index += size) {
    const isLast = index + size >= content.length;
    events.push({
      id: "mock-completion",
      object: "chat.completion.chunk",
      created: 1,
      model: MODEL_ID,
      choices: [
        {
          index: 0,
          delta: index === 0 ? { role: "assistant", content: content.slice(index, index + size) } : { content: content.slice(index, index + size) },
          finish_reason: isLast ? finishReason : null,
        },
      ],
    });
  }
  events.push({
    id: "mock-completion",
    object: "chat.completion.chunk",
    created: 1,
    model: MODEL_ID,
    choices: [],
    usage: { prompt_tokens: 120, completion_tokens: 600 },
  });
  return events;
}

async function mockModelApi(page: Page, maxTokensSeen: number[]): Promise<void> {
  await page.route(`${MOCK_ORIGIN}/**`, async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: CORS_HEADERS, body: "" });
      return;
    }
    const url = new URL(request.url());
    if (url.pathname === "/v1/models") {
      await route.fulfill({
        status: 200,
        headers: { ...CORS_HEADERS, "content-type": "application/json" },
        body: JSON.stringify({ object: "list", data: [{ id: MODEL_ID }] }),
      });
      return;
    }
    if (url.pathname === "/v1/chat/completions") {
      const body = request.postDataJSON() as { max_tokens?: number };
      const maxTokens = body.max_tokens ?? 0;
      maxTokensSeen.push(maxTokens);
      const content =
        maxTokens < 8192
          ? "```html\n<!doctype html><html><head><title>被截断</title></head><body><h1>没有尾巴"
          : `说明：这是一个模拟的完整应用。\n\`\`\`html\n${FULL_HTML}\n\`\`\``;
      await route.fulfill({
        status: 200,
        headers: { ...CORS_HEADERS, "content-type": "text/event-stream; charset=utf-8" },
        body: sse(textChunks(content, maxTokens < 8192 ? "length" : "stop")),
      });
      return;
    }
    await route.fulfill({ status: 404, headers: CORS_HEADERS, body: "not found" });
  });
}

test("auto-fetches the model and generates a full HTML app without a 4K output cutoff", async ({ page }) => {
  const maxTokensSeen: number[] = [];
  await mockModelApi(page, maxTokensSeen);
  await page.goto("/");

  await page.getByRole("button", { name: /连接模型服务（填写 API URL 与 Key）/ }).click();
  await page.getByRole("button", { name: /模型服务/ }).first().click();
  await page.getByLabel("Base URL").fill(`${MOCK_ORIGIN}/v1`);
  await page.getByPlaceholder("sk-…").fill("sk-mock-key");

  const modelInput = page.getByLabel("模型", { exact: true });
  await expect(modelInput).toHaveValue(MODEL_ID, { timeout: 10_000 });

  await page.getByRole("button", { name: "保存" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const composer = page.getByLabel("描述你想生成的应用");
  await composer.fill("做一个周末市集摊位预约页，能填姓名、手机号和摊位类型，并显示剩余名额");
  await composer.press("Enter");
  await page.waitForURL(/\/p\/[^/]+$/);

  await expect(page.frameLocator('iframe[title="应用预览"]').getByRole("heading", { name: "模拟周末市集" })).toBeVisible({
    timeout: 60_000,
  });
  if (process.env.E2E_SCREENSHOT) {
    await page.screenshot({ path: process.env.E2E_SCREENSHOT, fullPage: false });
  }
  expect(maxTokensSeen.length).toBeGreaterThan(0);
  expect(maxTokensSeen[0]).toBeGreaterThanOrEqual(8192);
});

test("composer textarea has no second focus outline inside the wrapper", async ({ page }) => {
  await page.goto("/");
  const area = page.getByLabel("描述你想生成的应用");
  await area.focus();
  const style = await area.evaluate((element) => {
    const computed = getComputedStyle(element);
    return { outlineStyle: computed.outlineStyle, outlineWidth: computed.outlineWidth, boxShadow: computed.boxShadow };
  });
  expect(style.outlineStyle === "none" || style.outlineWidth === "0px").toBe(true);
  expect(style.boxShadow).toBe("none");
});
