import { describe, expect, it } from 'vitest';
import { McpClientManager } from './mcp.js';
import { executeTools } from './tools.js';
import type { McpConnection } from './mcp.js';

function fakeConnection(): McpConnection & { calls: number; change(): void } {
  const connection = {
    calls: 0, onCatalogChange: undefined as (() => void) | undefined,
    change() { this.onCatalogChange?.(); },
    async listTools() { return [{ name: 'search', description: 'search', inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'], additionalProperties: false }, annotations: { readOnlyHint: true } }]; },
    async callTool() { this.calls++; return { content: [{ type: 'text', text: 'found' }], structuredContent: { count: 1 } }; },
    async listResources() { return [{ uri: 'docs://guide', name: 'guide' }]; },
    async listResourceTemplates() { return []; },
    async readResource() { return { contents: [{ uri: 'docs://guide', text: 'guide body' }] }; },
    async listPrompts() { return [{ name: 'explain', description: 'Explain' }]; },
    async getPrompt() { return { messages: [{ role: 'user', content: { type: 'text', text: 'explain this' } }] }; },
    async close() {}
  };
  return connection;
}

describe('MCP manager', () => {
  it('namespaces same-name tools and treats annotations as untrusted', async () => {
    const manager = new McpClientManager({
      servers: [{ id: 'a', transport: 'streamable-http', url: 'https://a.example/mcp' }, { id: 'b', transport: 'streamable-http', url: 'https://b.example/mcp' }],
      connector: async () => fakeConnection()
    });
    const prepared = await manager.prepareStep(new AbortController().signal);
    const tools = prepared.tools.filter(t => t.name.startsWith('mcp_') && t.name.includes('search'));
    expect(tools).toHaveLength(2);
    expect(new Set(tools.map(t => t.name)).size).toBe(2);
    expect(tools.every(t => t.effect === 'external' && t.execution === 'exclusive')).toBe(true);
    const results = await executeTools([{ id: 'i', name: tools[0]!.name, arguments: { status: 'valid', value: { q: 'x' } } }], prepared.tools, {
      signal: new AbortController().signal, authorize: async () => true
    });
    expect(results[0]).toMatchObject({ outcome: 'succeeded', content: 'found', data: { count: 1 } });
    await manager.close();
  });

  it('rejects stale bindings and never replays uncertain calls after disconnect', async () => {
    const connection = fakeConnection();
    let connects = 0;
    connection.callTool = async () => { connection.calls++; throw new Error('connection lost after dispatch'); };
    const manager = new McpClientManager({ servers: [{ id: 'a', transport: 'streamable-http', url: 'https://a.example' }], connector: async () => { connects++; return connection; } });
    const tools = (await manager.prepareStep(new AbortController().signal)).tools;
    const tool = tools.find(t => t.name.includes('search'))!;
    const result = await executeTools([{ id: 'i', name: tool.name, arguments: { status: 'valid', value: { q: 'x' } } }], tools, {
      signal: new AbortController().signal, authorize: async () => true
    });
    expect(result[0]!.outcome).toBe('unknown');
    expect(connection.calls).toBe(1);
    expect(connects).toBe(1);
    connection.change();
    await expect(tool.assertBinding?.()).rejects.toThrow(/stale|binding/i);
    await manager.close();
  });

  it('supports resources and prompt material without injecting trusted system instructions', async () => {
    const manager = new McpClientManager({ servers: [{ id: 'a', transport: 'streamable-http', url: 'https://a.example' }], connector: async () => fakeConnection() });
    await manager.prepareStep(new AbortController().signal);
    expect(await manager.readResource('a', 'docs://guide', new AbortController().signal)).toMatchObject({ contents: [{ text: 'guide body' }] });
    expect(await manager.getPrompt('a', 'explain', {}, new AbortController().signal)).toMatchObject({ messages: [{ role: 'user' }] });
    await manager.close();
  });

  it('uses the official HTTP transport with explicit auth and tools/resources/prompts', async () => {
    const methods: string[] = [];
    const fetcher: typeof fetch = async (_url, init) => {
      if (init?.method !== 'POST') return new Response(null, { status: 405 });
      const body = JSON.parse(String(init.body));
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer secret');
      methods.push(body.method);
      if (body.id === undefined) return new Response(null, { status: 202 });
      const results: Record<string, unknown> = {
        initialize: { protocolVersion: '2025-11-25', capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: 'test', version: '1' } },
        'tools/list': { tools: [{ name: 'search', inputSchema: { type: 'object' } }] },
        'resources/list': { resources: [] }, 'resources/templates/list': { resourceTemplates: [] }, 'prompts/list': { prompts: [] }
      };
      return Response.json({ jsonrpc: '2.0', id: body.id, result: results[body.method] ?? {} });
    };
    const manager = new McpClientManager({ servers: [{ id: 'http', transport: 'streamable-http', url: 'https://fixture.example/mcp', token: async () => 'secret' }], fetch: fetcher });
    expect((await manager.prepareStep(new AbortController().signal)).tools.some(t => t.name.includes('search'))).toBe(true);
    expect(methods).toContain('initialize');
    expect(methods).toContain('tools/list');
    await manager.close();
  });
});
