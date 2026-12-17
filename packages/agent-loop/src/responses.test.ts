import { expect, it } from "vitest";
import { createSession, createMemoryJournal } from "./index";
import { OpenAIResponsesProvider } from "./providers";
import type { ModelEvent, ModelRequest } from "./contracts";
const request: ModelRequest = {
  model: "gpt-6.1-sol",
  messages: [
    { role: "system", content: "Build tools" },
    { role: "user", content: "hello" },
  ],
  tools: [],
  maxOutputTokens: 8192,
};
function stream(events: unknown[]) {
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}
it("uses Responses input, images and flat function tools, and replays function outputs with store disabled", async () => {
  let body: any,
    url = "";
  const adapter = new OpenAIResponsesProvider({
    apiKey: () => "test-only",
    baseUrl: "https://gateway.example/v1",
    fetch: async (input, init) => {
      url = String(input);
      body = JSON.parse(String(init?.body));
      return stream([
        { type: "response.output_text.delta", delta: "done" },
        {
          type: "response.completed",
          response: {
            status: "completed",
            usage: { input_tokens: 12, output_tokens: 3 },
          },
        },
      ]);
    },
  });
  const events: ModelEvent[] = [];
  for await (const event of adapter.stream(
    {
      ...request,
      messages: [
        ...request.messages,
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "call1",
              name: "read_files",
              arguments: { status: "valid", value: { paths: ["a"] } },
            },
          ],
        },
        { role: "tool", toolCallId: "call1", content: "file contents" },
        {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "url",
                url: "https://images.example/reference.png",
              },
            },
          ],
        },
      ],
      tools: [
        {
          name: "read_files",
          description: "read",
          inputSchema: {
            type: "object",
            properties: { paths: { type: "array", items: { type: "string" } } },
          },
        },
      ],
    },
    new AbortController().signal,
  ))
    events.push(event);
  expect(url).toBe("https://gateway.example/v1/responses");
  expect(body).toMatchObject({
    store: false,
    stream: true,
    max_output_tokens: 8192,
    tools: [{ type: "function", name: "read_files", strict: false }],
    input: expect.arrayContaining([
      {
        type: "function_call",
        call_id: "call1",
        name: "read_files",
        arguments: '{"paths":["a"]}',
      },
      {
        type: "function_call_output",
        call_id: "call1",
        output: "file contents",
      },
    ]),
  });
  expect(body.input.at(-1).content[0]).toMatchObject({
    type: "input_image",
    image_url: "https://images.example/reference.png",
  });
  expect(events).toContainEqual({ type: "text", delta: "done" });
  expect(events.at(-1)).toEqual({ type: "finish", reason: "stop" });
});
it("assembles streamed tool arguments by call ID and preserves native reasoning for replay", async () => {
  const reasoning = {
    type: "reasoning",
    id: "rs1",
    summary: [],
    encrypted_content: "opaque",
  };
  const adapter = new OpenAIResponsesProvider({
    apiKey: () => "test",
    fetch: async () =>
      stream([
        {
          type: "response.output_item.added",
          output_index: 0,
          item: {
            type: "function_call",
            id: "fc1",
            call_id: "call1",
            name: "write_files",
            arguments: "",
          },
        },
        {
          type: "response.function_call_arguments.delta",
          item_id: "fc1",
          output_index: 0,
          delta: '{"files":',
        },
        {
          type: "response.function_call_arguments.delta",
          item_id: "fc1",
          output_index: 0,
          delta: "[]}",
        },
        { type: "response.output_item.done", output_index: 1, item: reasoning },
        {
          type: "response.completed",
          response: {
            status: "completed",
            output: [
              reasoning,
              {
                type: "function_call",
                id: "fc1",
                call_id: "call1",
                name: "write_files",
                arguments: '{"files":[]}',
              },
            ],
          },
        },
      ]),
  });
  const events = [];
  for await (const event of adapter.stream(
    request,
    new AbortController().signal,
  ))
    events.push(event);
  expect(events.filter((event) => event.type === "tool.start")).toEqual([
    { type: "tool.start", id: "call1", name: "write_files" },
  ]);
  expect(
    events
      .filter((event) => event.type === "tool.delta")
      .map((event) => (event as any).delta)
      .join(""),
  ).toBe('{"files":[]}');
  expect(events).toContainEqual({
    type: "native",
    value: { responses_items: [reasoning] },
  });
  expect(events.at(-1)).toEqual({ type: "finish", reason: "tool_calls" });
});
it.each([
  ["max_output_tokens", "length"],
  ["length", "length"],
  ["content_filter", "content_filter"],
])(
  "maps incomplete reason %s without dispatching truncated calls",
  async (reason, expected) => {
    const adapter = new OpenAIResponsesProvider({
      apiKey: () => "test",
      fetch: async () =>
        stream([
          {
            type: "response.incomplete",
            response: { status: "incomplete", incomplete_details: { reason } },
          },
        ]),
    });
    const events = [];
    for await (const event of adapter.stream(
      request,
      new AbortController().signal,
    ))
      events.push(event);
    expect(events.at(-1)).toEqual({ type: "finish", reason: expected });
  },
);
it("rejects missing terminal events and propagates provider failures", async () => {
  for (const events of [
    [],
    [
      {
        type: "response.failed",
        response: { error: { code: "invalid_request", message: "rejected" } },
      },
    ],
  ]) {
    const adapter = new OpenAIResponsesProvider({
      apiKey: () => "test",
      fetch: async () => stream(events),
    });
    await expect(
      (async () => {
        for await (const _ of adapter.stream(
          request,
          new AbortController().signal,
        )) {
        }
      })(),
    ).rejects.toThrow();
  }
});
it("does not duplicate terminal-only text or arguments, and replays encrypted reasoning items", async () => {
  const reasoning = {
      id: "rs1",
      type: "reasoning",
      summary: [],
      encrypted_content: "opaque",
    },
    bodies: any[] = [];
  let call = 0;
  const adapter = new OpenAIResponsesProvider({
    apiKey: () => "test",
    fetch: async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return stream([
        {
          type: "response.completed",
          response: {
            status: "completed",
            output:
              call++ === 0
                ? [
                    reasoning,
                    {
                      type: "message",
                      content: [
                        { type: "output_text", text: "one" },
                        { type: "output_text", text: "two" },
                      ],
                    },
                    {
                      type: "function_call",
                      id: "fc",
                      call_id: "call",
                      name: "read",
                      arguments: "{}",
                    },
                  ]
                : [],
          },
        },
      ]);
    },
  });
  const events = [];
  for await (const event of adapter.stream(
    request,
    new AbortController().signal,
  ))
    events.push(event);
  expect(
    events
      .filter((event) => event.type === "text")
      .map((event) => (event as any).delta)
      .join(""),
  ).toBe("onetwo");
  for await (const _ of adapter.stream(
    {
      ...request,
      messages: [
        {
          role: "assistant",
          content: "onetwo",
          native: { responses_items: [reasoning] },
          toolCalls: [
            {
              id: "call",
              name: "read",
              arguments: { status: "valid", value: {} },
            },
          ],
        },
        { role: "tool", toolCallId: "call", content: "result" },
      ],
    },
    new AbortController().signal,
  )) {
  }
  expect(bodies[1].input[0]).toEqual(reasoning);
  expect(bodies[1].store).toBe(false);
});
it("does not turn a failed terminal status into a successful stop", async () => {
  const adapter = new OpenAIResponsesProvider({
    apiKey: () => "test",
    fetch: async () =>
      stream([
        {
          type: "response.completed",
          response: { status: "failed", error: { message: "failed upstream" } },
        },
      ]),
  });
  await expect(
    (async () => {
      for await (const _ of adapter.stream(
        request,
        new AbortController().signal,
      )) {
      }
    })(),
  ).rejects.toThrow();
});
it("streams only provider-public reasoning summaries and preserves them at the durable native boundary", async () => {
  let body: any;
  const item = {
    id: "reason1",
    type: "reasoning",
    summary: [
      { type: "summary_text", text: "I will inspect the files first." },
    ],
    encrypted_content: "opaque-private-payload",
  };
  const adapter = new OpenAIResponsesProvider({
    apiKey: () => "test",
    fetch: async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return stream([
        {
          type: "response.reasoning_summary_text.delta",
          item_id: "reason1",
          summary_index: 0,
          delta: "I will inspect ",
        },
        {
          type: "response.reasoning_summary_text.delta",
          item_id: "reason1",
          summary_index: 0,
          delta: "the files first.",
        },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.output_text.delta", delta: "done" },
        {
          type: "response.completed",
          response: { status: "completed", output: [item] },
        },
      ]);
    },
  });
  const events = [];
  for await (const event of adapter.stream(
    request,
    new AbortController().signal,
  ))
    events.push(event);
  expect(body.reasoning).toEqual({ summary: "auto" });
  const summaries = events.filter(
    (event) => event.type === "reasoning.summary",
  );
  expect(summaries.map((event) => (event as any).delta).join("")).toBe(
    "I will inspect the files first.",
  );
  expect(JSON.stringify(summaries)).not.toContain("opaque-private-payload");
  expect(events).toContainEqual({
    type: "native",
    value: { responses_items: [item] },
  });
});
it("commits a public summary even when the response fails before an assistant message is committed", async () => {
  const journal = createMemoryJournal();
  const adapter = new OpenAIResponsesProvider({
    apiKey: () => "test",
    fetch: async () =>
      stream([
        {
          type: "response.reasoning_summary_text.delta",
          item_id: "reason1",
          summary_index: 0,
          delta: "Checking the current files.",
        },
        {
          type: "response.failed",
          response: { error: { message: "upstream failed" } },
        },
      ]),
  });
  const session = await createSession({
    sessionId: "summary-failure",
    journal,
    model: adapter,
    modelId: "test",
  });
  try {
    await (
      await session.start({ text: "test" })
    ).result;
    const summary = (await journal.read("summary-failure")).find(
      (event) => event.type === "reasoning.summary",
    );
    expect(summary?.payload).toMatchObject({
      text: "Checking the current files.",
    });
  } finally {
    await session.close();
  }
});
