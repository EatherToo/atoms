import { describe, expect, it } from 'vitest';
import { AnthropicProvider, OpenAIChatProvider } from './providers.js';
import { runModelStep } from './model.js';
import { imageFromBase64, imageFromUrl } from './images.js';
import type { ModelRequest } from './contracts.js';
import { PNG_BASE64 } from './testing-images.js';

const inline = () => imageFromBase64(PNG_BASE64, 'image/png', { detail: 'high' });
const remote = () => imageFromUrl('https://images.example/photo.png');
const openAIReply = () => new Response('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
const anthropicReply = () => new Response('data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\ndata: {"type":"message_stop"}\n\n');
const request = (messages: unknown[]): ModelRequest => ({ model: 'vision-model', messages, tools: [], maxOutputTokens: 100 }) as ModelRequest;

describe('native vision provider mapping', () => {
  it('sends ordered OpenAI image_url blocks, base64 data URLs and detail hints', async () => {
    let body: any;
    const adapter = new OpenAIChatProvider({ apiKey: () => 'key', fetch: async (_url, init) => { body = JSON.parse(String(init?.body)); return openAIReply(); } });
    await runModelStep(adapter, request([{ role: 'user', content: [{ type: 'text', text: 'before' }, inline(), { type: 'text', text: 'after' }, remote()] }]), { signal: new AbortController().signal });
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'before' },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_BASE64}`, detail: 'high' } },
      { type: 'text', text: 'after' },
      { type: 'image_url', image_url: { url: 'https://images.example/photo.png' } }
    ]);
  });

  it('sends native Anthropic base64 and URL image sources', async () => {
    let body: any;
    const adapter = new AnthropicProvider({ apiKey: () => 'key', fetch: async (_url, init) => { body = JSON.parse(String(init?.body)); return anthropicReply(); } });
    await runModelStep(adapter, request([{ role: 'user', content: [{ type: 'text', text: 'describe' }, inline(), remote()] }]), { signal: new AbortController().signal });
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'describe' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } },
      { type: 'image', source: { type: 'url', url: 'https://images.example/photo.png' } }
    ]);
  });

  it('rejects image-disabled adapters before requesting credentials or opening HTTP', async () => {
    let keys = 0, calls = 0;
    for (const Provider of [OpenAIChatProvider, AnthropicProvider]) {
      const adapter = new Provider({ supportsImages: false, apiKey: () => { keys++; return 'key'; }, fetch: async () => { calls++; return openAIReply(); } });
      await expect(runModelStep(adapter, request([{ role: 'user', content: [inline()] }]), { signal: new AbortController().signal })).rejects.toThrow(/image|vision/i);
    }
    expect(keys).toBe(0);
    expect(calls).toBe(0);
  });

  it('keeps OpenAI tool results adjacent and projects their images into a following user vision message', async () => {
    let body: any;
    const adapter = new OpenAIChatProvider({ apiKey: () => 'key', fetch: async (_url, init) => { body = JSON.parse(String(init?.body)); return openAIReply(); } });
    await runModelStep(adapter, request([
      { role: 'assistant', content: '', toolCalls: [
        { id: 'a', name: 'screenshot', arguments: { status: 'valid', value: {} } },
        { id: 'b', name: 'read', arguments: { status: 'valid', value: {} } }
      ] },
      { role: 'tool', toolCallId: 'a', name: 'screenshot', content: [{ type: 'text', text: 'Screenshot' }, inline()] },
      { role: 'tool', toolCallId: 'b', name: 'read', content: 'file contents' },
      { role: 'user', content: 'What changed?' }
    ]), { signal: new AbortController().signal });
    expect(body.messages.slice(1, 3).map((message: any) => message.role)).toEqual(['tool', 'tool']);
    expect(body.messages[1].content).toContain('Screenshot');
    expect(body.messages[3].role).toBe('user');
    expect(body.messages[3].content.some((part: any) => part.type === 'image_url')).toBe(true);
    expect(body.messages[4].content).toBe('What changed?');
  });

  it('maps Anthropic tool images inside tool_result and never stringifies image objects', async () => {
    let body: any;
    const adapter = new AnthropicProvider({ apiKey: () => 'key', fetch: async (_url, init) => { body = JSON.parse(String(init?.body)); return anthropicReply(); } });
    await runModelStep(adapter, request([
      { role: 'assistant', content: '', toolCalls: [{ id: 'photo', name: 'screenshot', arguments: { status: 'valid', value: {} } }] },
      { role: 'tool', toolCallId: 'photo', content: [{ type: 'text', text: 'Screenshot' }, inline()] }
    ]), { signal: new AbortController().signal });
    expect(body.messages[1].content[0]).toMatchObject({
      type: 'tool_result', tool_use_id: 'photo', content: [
        { type: 'text', text: 'Screenshot' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } }
      ]
    });
  });
});
