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

async function mockModelApi(page: Page, maxTokensSeen: number[], chatBodies: unknown[] = []): Promise<void> {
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
      if (body.max_tokens === 512) {
        await route.fulfill({
          status: 200,
          headers: { ...CORS_HEADERS, "content-type": "text/event-stream; charset=utf-8" },
          body: sse(textChunks("周末市集预约", "stop")),
        });
        return;
      }
      const maxTokens = body.max_tokens ?? 0;
      if (maxTokens === 16384) {
        await route.fulfill({
          status: 200,
          headers: { ...CORS_HEADERS, "content-type": "text/event-stream; charset=utf-8" },
          body: sse(textChunks("你好，我是陪伴模型", "stop")),
        });
        return;
      }
      maxTokensSeen.push(maxTokens);
      chatBodies.push(body);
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
  const chatBodies: unknown[] = [];
  await mockModelApi(page, maxTokensSeen, chatBodies);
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
  await expect(page.getByText("周末市集预约").first()).toBeVisible({ timeout: 10_000 });
  const aiReply = await page
    .frameLocator('iframe[title="应用预览"]')
    .locator("body")
    .evaluate(async () =>
      (window as unknown as { atoms: { ai: { chat: (messages: unknown[]) => Promise<string> } } }).atoms.ai.chat([
        { role: "user", content: "你好" },
      ]),
    );
  expect(aiReply).toBe("你好，我是陪伴模型");
  expect(maxTokensSeen.length).toBeGreaterThan(0);
  expect(maxTokensSeen[0]).toBe(393216);

  await page.getByLabel("输入修改要求").evaluate((element) => {
    const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), (char) => char.charCodeAt(0));
    const file = new File([bytes], "pasted.png", { type: "image/png" });
    const data = new DataTransfer();
    data.items.add(file);
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    element.dispatchEvent(event);
  });
  await expect(page.getByAltText("待发送图片 1")).toBeVisible();
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => chatBodies.length).toBeGreaterThanOrEqual(2);
  expect(JSON.stringify(chatBodies[1])).toContain("image_url");
  await expect(page.getByAltText("用户上传的参考图")).toBeVisible();
  await expect(page.getByLabel("停止生成")).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByText("Agent 正在执行")).toHaveCount(0);
  await expect(page.getByText("校验与渲染预览").last()).toBeVisible();
  if (process.env.E2E_IMAGE_SCREENSHOT) {
    await page.screenshot({ path: process.env.E2E_IMAGE_SCREENSHOT, fullPage: false });
  }

  const [popup] = await Promise.all([
    page.context().waitForEvent("page"),
    page.getByLabel("在新窗口打开预览").click(),
  ]);
  await popup.waitForLoadState();
  await popup.waitForTimeout(500);
  const popupMetrics = await popup.evaluate(() => {
    const header = document.querySelector("header")?.getBoundingClientRect();
    const frame = document.querySelector('iframe[title="应用预览"]')?.getBoundingClientRect();
    return {
      url: location.pathname,
      headerHeight: header?.height ?? 0,
      frameWidth: frame?.width ?? 0,
      frameHeight: frame?.height ?? 0,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      stylesheets: document.styleSheets.length,
      inlineStyles: document.querySelectorAll("style").length,
      externalStylesheets: document.querySelectorAll('link[rel="stylesheet"]').length,
      classes: document.body.firstElementChild?.className.slice(0, 80) ?? "",
    };
  });
  console.log("popup metrics", popupMetrics);
  if (process.env.E2E_POPUP_SCREENSHOT) await popup.screenshot({ path: process.env.E2E_POPUP_SCREENSHOT });
  expect(popupMetrics.inlineStyles).toBeGreaterThan(0);
  expect(popupMetrics.externalStylesheets).toBe(0);
  expect(popupMetrics.headerHeight).toBeGreaterThanOrEqual(40);
  expect(popupMetrics.frameWidth).toBeGreaterThan(popupMetrics.viewportWidth - 80);
  await popup.close();

  await page.goto(`${page.url()}/preview`);
  await expect(page.locator('iframe[title="应用预览"]')).toBeVisible();
  const metrics = await page.evaluate(() => {
    const header = document.querySelector("header")?.getBoundingClientRect();
    const frame = document.querySelector('iframe[title="应用预览"]')?.getBoundingClientRect();
    return {
      headerHeight: header?.height ?? 0,
      frameWidth: frame?.width ?? 0,
      frameHeight: frame?.height ?? 0,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      stylesheets: document.styleSheets.length,
    };
  });
  expect(metrics.stylesheets).toBeGreaterThan(0);
  expect(metrics.headerHeight).toBeGreaterThanOrEqual(40);
  expect(metrics.frameWidth).toBeGreaterThan(metrics.viewportWidth - 80);
  expect(metrics.frameHeight).toBeGreaterThan(metrics.viewportHeight - 150);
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
