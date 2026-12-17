import { describe, expect, it } from 'vitest';
import { ResponseAccumulator, parseSSE, runModelStep } from './model.js';
import type { ModelAdapter, ModelEvent } from './contracts.js';
import { AnthropicProvider, OpenAIChatProvider, OpenAIResponsesProvider } from './providers.js';

describe('model transport and attempt isolation', () => {
  it('standardizes real context usage without double-counting cached OpenAI tokens', async () => {
    const request = { model: 'm', messages: [], tools: [], maxOutputTokens: 100 };
    const anthropic = new AnthropicProvider({ apiKey: () => 'key', fetch: async () => new Response([
      { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 } } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
      { type: 'message_stop' }
    ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')) });
    const a = await runModelStep(anthropic, request, { signal: new AbortController().signal });
    expect(a.usage[0]).toMatchObject({ inputTokens: 10, cacheReadTokens: 100, cacheWriteTokens: 20, contextTokens: 130 });
    const openai = new OpenAIChatProvider({ apiKey: () => 'key', fetch: async () => new Response([
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 120, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 100 } } }
    ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n') });
    const b = await runModelStep(openai, request, { signal: new AbortController().signal });
    expect(b.usage[0]).toMatchObject({ inputTokens: 120, cacheReadTokens: 100, contextTokens: 120 });
  });
  it('streams OpenAI reasoning_content deltas as reasoning summaries', async () => {
    const provider = new OpenAIChatProvider({ apiKey: () => 'key', fetch: async () => new Response([
      { choices: [{ delta: { reasoning_content: '先查' } }] },
      { choices: [{ delta: { reasoning_content: '资料' } }] },
      { choices: [{ delta: { content: '完成' }, finish_reason: 'stop' }] }
    ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n') });
    const events: ModelEvent[] = [];
    for await (const event of provider.stream({ model: 'm', messages: [], tools: [], maxOutputTokens: 100 }, new AbortController().signal)) events.push(event);
    const summaries = events.filter((event): event is Extract<ModelEvent, { type: 'reasoning.summary' }> => event.type === 'reasoning.summary');
    expect(summaries.map(event => event.delta).join('')).toBe('先查资料');
    expect(summaries.every(event => event.id === 'reasoning_content')).toBe(true);
    expect(events).toContainEqual({ type: 'text', delta: '完成' });
  });

  it('streams Anthropic thinking deltas as reasoning summaries', async () => {
    const provider = new AnthropicProvider({ apiKey: () => 'key', fetch: async () => new Response([
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先想' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '一下' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '完成' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' }
    ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')) });
    const events: ModelEvent[] = [];
    for await (const event of provider.stream({ model: 'm', messages: [], tools: [], maxOutputTokens: 100 }, new AbortController().signal)) events.push(event);
    const summaries = events.filter((event): event is Extract<ModelEvent, { type: 'reasoning.summary' }> => event.type === 'reasoning.summary');
    expect(summaries.map(event => event.delta).join('')).toBe('先想一下');
    expect(summaries[0]?.id).toBe('thinking:0');
  });

  it('streams DeepSeek Responses reasoning_text deltas as reasoning summaries', async () => {
    const provider = new OpenAIResponsesProvider({ apiKey: () => 'key', fetch: async () => new Response([
      { type: 'response.reasoning_text.delta', item_id: 'rs1', output_index: 0, delta: '先想' },
      { type: 'response.reasoning_text.delta', item_id: 'rs1', output_index: 0, delta: '一下' },
      { type: 'response.output_text.delta', delta: '完成' },
      { type: 'response.completed', response: { status: 'completed' } }
    ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')) });
    const events: ModelEvent[] = [];
    for await (const event of provider.stream({ model: 'deepseek-flash', messages: [], tools: [], maxOutputTokens: 100 }, new AbortController().signal)) events.push(event);
    const summaries = events.filter((event): event is Extract<ModelEvent, { type: 'reasoning.summary' }> => event.type === 'reasoning.summary');
    expect(summaries.map(event => event.delta).join('')).toBe('先想一下');
    expect(summaries[0]?.id).toBe('rs1');
    expect(events).toContainEqual({ type: 'text', delta: '完成' });
  });

  it('parses multiline SSE and arbitrary UTF-8 byte boundaries', async () => {
    const data = new TextEncoder().encode(': ping\r\nevent: message\r\ndata: {"text":\r\ndata: "中文"}\r\n\r\n');
    const body = new ReadableStream<Uint8Array>({ start(c) { for (const byte of data) c.enqueue(new Uint8Array([byte])); c.close(); } });
    const events = [];
    for await (const event of parseSSE(body)) events.push(event);
    expect(events).toEqual([{ event: 'message', data: '{"text":\n"中文"}' }]);
  });

  it('rejects missing finish and never repairs malformed arguments into executable defaults', () => {
    const a = new ResponseAccumulator();
    a.apply({ type: 'text', delta: 'partial' });
    expect(() => a.finish()).toThrow();
    a.apply({ type: 'tool.start', id: 't', name: 'write' });
    a.apply({ type: 'tool.delta', id: 't', delta: '{"path":' });
    a.apply({ type: 'finish', reason: 'tool_calls' });
    expect(a.finish().toolCalls[0]!.arguments).toMatchObject({ status: 'invalid', raw: '{"path":' });
  });

  it('retains initial input and cumulative output usage without double counting', () => {
    const a = new ResponseAccumulator();
    a.apply({ type: 'usage', usage: { inputTokens: 100 } });
    a.apply({ type: 'usage', usage: { outputTokens: 10 } });
    a.apply({ type: 'usage', usage: { outputTokens: 20 } });
    a.apply({ type: 'finish', reason: 'stop' });
    expect(a.finish().usage).toMatchObject({ inputTokens: 100, outputTokens: 20 });
  });

  it('isolates a failed attempt and charges every attempt', async () => {
    let n = 0;
    const model: ModelAdapter = {
      id: 'test',
      async *stream() {
        n++;
        if (n === 1) {
          yield { type: 'text', delta: 'bad-prefix' };
          throw Object.assign(new Error('network'), { retryable: true });
        }
        yield { type: 'text', delta: 'good' };
        yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 2 } };
        yield { type: 'finish', reason: 'stop' };
      }
    };
    const attempts: unknown[] = [];
    const result = await runModelStep(model, { model: 'm', messages: [], tools: [], maxOutputTokens: 100 }, {
      signal: new AbortController().signal, maxAttempts: 2, allowPartialRetry: true, retryDelayMs: 0,
      onAttempt: async attempt => { attempts.push(attempt); }
    });
    expect(result.response.text).toBe('good');
    expect(attempts).toHaveLength(2);
    expect(result.usage).toHaveLength(2);
    expect(result.usage[0]!.completeness).toBe('unknown');
  });

  it('does not automatically retry a partial stream by default', async () => {
    let calls = 0;
    const model: ModelAdapter = { id: 'test', async *stream() {
      calls++;
      yield { type: 'text', delta: 'partial' } satisfies ModelEvent;
      throw Object.assign(new Error('network'), { retryable: true });
    } };
    await expect(runModelStep(model, { model: 'm', messages: [], tools: [], maxOutputTokens: 100 }, {
      signal: new AbortController().signal, maxAttempts: 3
    })).rejects.toThrow('network');
    expect(calls).toBe(1);
  });

  it('maps Anthropic input-at-start, output-at-end and explicit finish', async () => {
    const frames = [
      { type: 'message_start', message: { usage: { input_tokens: 12 } } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
      { type: 'message_stop' }
    ];
    const adapter = new AnthropicProvider({ apiKey: () => 'secret', fetch: async () => new Response(frames.map(f => `data: ${JSON.stringify(f)}\n\n`).join('')) });
    const result = await runModelStep(adapter, { model: 'm', messages: [], tools: [], maxOutputTokens: 50 }, { signal: new AbortController().signal });
    expect(result.response.text).toBe('hello');
    expect(result.usage[0]).toMatchObject({ inputTokens: 12, outputTokens: 4 });
  });

  it('handles OpenAI usage-only frames and SSE errors', async () => {
    const adapter = new OpenAIChatProvider({ apiKey: () => 'secret', fetch: async () => new Response([
      { choices: [{ delta: { content: 'ok' }, finish_reason: null }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } }
    ].map(f => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n') });
    const request = { model: 'm', messages: [], tools: [], maxOutputTokens: 50 };
    const result = await runModelStep(adapter, request, { signal: new AbortController().signal });
    expect(result.usage[0]).toMatchObject({ inputTokens: 5, outputTokens: 2 });
    const failed = new AnthropicProvider({ apiKey: () => 'secret', fetch: async () => new Response('data: {"type":"error","error":{"type":"overloaded_error","message":"busy"}}\n\n') });
    await expect(runModelStep(failed, request, { signal: new AbortController().signal, maxAttempts: 1 })).rejects.toThrow('busy');
  });
});
