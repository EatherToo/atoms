import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createBrowserHost, createBrowserSkillExecutor } from './host.js';
import { createMemoryOwnership } from './storage.js';
import { createMemorySkillSource } from '../skills.js';
import type { ModelAdapter } from '../contracts.js';

describe('Browser host', () => {
  it('runs and reopens a virtual project without Node filesystem access', async () => {
    const host = await createBrowserHost({ databaseName: crypto.randomUUID(), ownership: createMemoryOwnership() });
    const model: ModelAdapter = { id: 'test', async *stream() { yield { type: 'text', delta: 'hello' }; yield { type: 'finish', reason: 'stop' }; } };
    try {
      const session = await host.createSession({ sessionId: 'browser', model, modelId: 'm' });
      expect((await (await session.start({ text: 'go' })).result).status).toBe('completed');
      await session.close();
      const restored = await host.openSession({ sessionId: 'browser', model, modelId: 'm' });
      expect(restored.snapshot().messages.at(-1)?.content).toBe('hello');
    } finally { await host.close(); }
  });

  it('rejects stdio configuration before starting any browser session', async () => {
    await expect(createBrowserHost({ databaseName: crypto.randomUUID(), ownership: createMemoryOwnership(), mcp: {
      servers: [{ id: 'bad', transport: 'stdio', command: 'node' }]
    } })).rejects.toThrow(/stdio|transport/i);
  });

  it('runs skill scripts only through an explicitly supplied isolated bridge', async () => {
    const source = createMemorySkillSource('s', { csv: { 'SKILL.md': '---\nname: csv\ndescription: CSV tools\n---\nbody', 'scripts/run.js': 'export function run(){return 42}' } });
    const snapshot = await source.snapshot('s/csv');
    let calls = 0;
    const executor = createBrowserSkillExecutor({ async runScript(request) { calls++; expect(request.entry).toBe('scripts/run.js'); return { outcome: 'succeeded', content: '42' }; } });
    expect((await executor.execute(snapshot, 'scripts/run.js', [], { invocationId: 'i', runId: 'r', signal: new AbortController().signal, emitProgress() {} })).content).toBe('42');
    expect(calls).toBe(1);
  });
});
