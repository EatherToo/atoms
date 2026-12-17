import { describe, expect, it } from 'vitest';
import { runLoop } from './core.js';
import type { Message, ModelAdapter, AgentTool } from './contracts.js';
import { resolveLimits } from './contracts.js';
import { eventObject } from './journal.js';

describe('standalone loop', () => {
  it('runs without a Session, browser API or filesystem and commits messages before tools', async () => {
    const history: Message[] = [{ role: 'user', content: 'read' }];
    const trace: string[] = [];
    let n = 0;
    const model: ModelAdapter = { id: 'test', async *stream() {
      if (n++ === 0) {
        yield { type: 'tool.start', id: 'a', name: 'read' };
        yield { type: 'tool.delta', id: 'a', delta: '{}' };
        yield { type: 'finish', reason: 'tool_calls' };
      } else yield { type: 'finish', reason: 'stop' };
    } };
    const tool: AgentTool = { name: 'read', description: 'read', inputSchema: { type: 'object' }, execution: 'exclusive', effect: 'read',
      async execute() { trace.push('effect'); return { outcome: 'succeeded', content: 'ok' }; } };
    const result = await runLoop({
      runId: 'r', model, modelId: 'm', limits: resolveLimits(), signal: new AbortController().signal,
      messages: () => history, prepareStep: async () => ({ tools: [tool], messages: [] }),
      commit: async events => { for (const e of events) { trace.push(e.type); if (e.type === 'message.committed') history.push(eventObject(e.payload).message as unknown as Message); } }
    });
    expect(result.reason).toBe('model_stop');
    expect(trace.indexOf('message.committed')).toBeLessThan(trace.indexOf('tool.started'));
    expect(trace.indexOf('tool.started')).toBeLessThan(trace.indexOf('effect'));
    expect(history.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
  });
});
