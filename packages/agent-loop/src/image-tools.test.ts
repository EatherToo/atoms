import { describe, expect, it } from 'vitest';
import { createSession } from './session.js';
import { imageFromBase64, messageImages } from './images.js';
import { PNG_BASE64 } from './testing-images.js';
import { McpClientManager } from './mcp.js';
import type { McpConnection } from './mcp.js';
import type { AgentTool, ModelAdapter } from './contracts.js';
import { executeTools } from './tools.js';

const image = () => imageFromBase64(PNG_BASE64, 'image/png');
const rawImage = () => ({ type: 'image', mimeType: 'image/png', data: PNG_BASE64 });
function connector(): McpConnection {
  return {
    async listTools() { return [{ name: 'screenshot', inputSchema: { type: 'object' } }]; },
    async callTool() { return { content: [{ type: 'text', text: 'Screenshot' }, rawImage()] }; },
    async listResources() { return [{ name: 'photo', uri: 'docs://photo', mimeType: 'image/png' }]; },
    async listResourceTemplates() { return []; },
    async readResource() { return { contents: [{ uri: 'docs://photo', mimeType: 'image/png', blob: PNG_BASE64 }] }; },
    async listPrompts() { return [{ name: 'inspect' }]; },
    async getPrompt() { return { messages: [{ role: 'user', content: rawImage() }] }; },
    async close() {}
  };
}

describe('tool images as native model input', () => {
  it('carries screenshot tool images into the next model request and durable history', async () => {
    let calls = 0, seen = false;
    const tool: AgentTool = { name: 'screenshot', description: 'screenshot', inputSchema: { type: 'object' }, effect: 'read', execution: 'exclusive',
      async execute() { return { outcome: 'succeeded', content: 'Screenshot', images: [image()] }; } };
    const model: ModelAdapter = { id: 'vision', async *stream(request) {
      if (calls++ === 0) {
        yield { type: 'tool.start', id: 'shot', name: 'screenshot' };
        yield { type: 'tool.delta', id: 'shot', delta: '{}' };
        yield { type: 'finish', reason: 'tool_calls' };
      } else {
        seen = request.messages.some(message => message.role === 'tool' && messageImages(message.content).length === 1);
        yield { type: 'finish', reason: 'stop' };
      }
    } };
    const session = await createSession({ model, modelId: 'vision', tools: [tool] });
    try {
      await (await session.start({ text: 'inspect screenshot' })).result;
      expect(seen).toBe(true);
      expect(session.snapshot().messages.filter(m => m.role === 'tool').flatMap(m => messageImages(m.content))).toHaveLength(1);
    } finally { await session.close(); }
  });

  it('normalizes MCP image content, resource blobs and prompt image material', async () => {
    const manager = new McpClientManager({ servers: [{ id: 'images', transport: 'streamable-http', url: 'https://fixture.example' }], connector: async () => connector() });
    try {
      const tools = (await manager.prepareStep(new AbortController().signal)).tools;
      const name = tools.find(tool => tool.name.startsWith('mcp_images_screenshot_'))!.name;
      const inputs = [
        { name, input: {} },
        { name: 'read_mcp_resource', input: { serverId: 'images', uri: 'docs://photo' } },
        { name: 'get_mcp_prompt', input: { serverId: 'images', name: 'inspect' } }
      ];
      for (const [index, input] of inputs.entries()) {
        const [result] = await executeTools([{ id: String(index), name: input.name, arguments: { status: 'valid', value: input.input } }], tools, {
          signal: new AbortController().signal, authorize: async () => true
        });
        expect(result!.outcome).toBe('succeeded');
        expect(result!.images).toEqual([image()]);
        expect(result!.content).not.toContain(PNG_BASE64);
      }
    } finally { await manager.close(); }
  });

  it('rejects invalid image output rather than treating arbitrary bytes as a picture', async () => {
    const tool: AgentTool = { name: 'invalid_image', description: 'invalid', inputSchema: { type: 'object' }, effect: 'read', execution: 'exclusive',
      async execute() { return { outcome: 'succeeded', content: '', images: [{ type: 'image', source: { type: 'base64', mediaType: 'image/png', data: 'INVALID' } }] }; } };
    const [result] = await executeTools([{ id: 'i', name: tool.name, arguments: { status: 'valid', value: {} } }], [tool], { signal: new AbortController().signal });
    expect(result!.outcome).toBe('failed');
    expect(result!.images).toBeUndefined();
  });
});
