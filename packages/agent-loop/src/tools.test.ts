import { describe, expect, it } from 'vitest';
import { executeTools } from './tools.js';
import type { AgentTool, ToolCall } from './contracts.js';

const call = (id: string, name: string, value: unknown = {}): ToolCall => ({
  id, name, arguments: { status: 'valid', value: value as never }
});
const tool = (name: string, execute: AgentTool['execute'], execution: AgentTool['execution'] = 'exclusive'): AgentTool => ({
  name, description: name, inputSchema: { type: 'object', additionalProperties: false },
  effect: 'read', execution, execute
});

describe('guarded tools', () => {
  it('waits for managed cleanup after cancellation instead of reporting idle with a live process', async () => {
    let started!: () => void;
    const executing = new Promise<void>(resolve => { started = resolve; });
    let cleaned = false;
    const controller = new AbortController();
    const managed = { ...tool('managed', async (_input, ctx) => {
      started();
      await new Promise<void>(resolve => ctx.signal.addEventListener('abort', () => {
        setTimeout(() => { cleaned = true; resolve(); }, 20);
      }, { once: true }));
      return { outcome: 'cancelled' as const, content: 'cleaned' };
    }), cancellation: 'managed' as const };
    const running = executeTools([call('m', 'managed')], [managed], { signal: controller.signal });
    await executing;
    controller.abort();
    const result = await running;
    expect(cleaned).toBe(true);
    expect(result[0]!.content).toBe('cleaned');
  });

  it('classifies stale capability bindings as not started', async () => {
    const stale = { ...tool('stale', async () => ({ outcome: 'succeeded' as const, content: 'bad' })),
      assertBinding: async () => { throw Object.assign(new Error('stale'), { code: 'MCP_STALE_BINDING' }); } };
    const results = await executeTools([call('s', 'stale')], [stale], { signal: new AbortController().signal });
    expect(results[0]!.outcome).toBe('not_started');
  });
  it('never executes invalid JSON, unknown tools or length-truncated calls', async () => {
    let executed = 0;
    const tools = [tool('x', async () => { executed++; return { outcome: 'succeeded', content: 'ok' }; })];
    const options = { signal: new AbortController().signal };
    expect((await executeTools([{ id: 't', name: 'x', arguments: { status: 'invalid', raw: '{', error: 'bad JSON' } }], tools, options))[0]!.outcome).toBe('failed');
    expect((await executeTools([call('u', 'unknown')], tools, options))[0]!.outcome).toBe('failed');
    expect((await executeTools([call('z', 'x')], tools, { ...options, truncated: true }))[0]!.outcome).toBe('not_started');
    expect(executed).toBe(0);
  });

  it('revalidates prepared input and authorizes exactly the executed value', async () => {
    const seen: unknown[] = [];
    const x = { ...tool('x', async input => { seen.push(input); return { outcome: 'succeeded' as const, content: 'ok' }; }),
      inputSchema: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'], additionalProperties: false } };
    const results = await executeTools([call('a', 'x', { n: 1 })], [x], {
      signal: new AbortController().signal,
      prepare: async () => ({ n: 2 }),
      authorize: async (_t, input) => { seen.push(input); return true; }
    });
    expect(results[0]!.outcome).toBe('succeeded');
    expect(seen).toEqual([{ n: 2 }, { n: 2 }]);
    await executeTools([call('b', 'x', { n: 1 })], [x], { signal: new AbortController().signal, prepare: async () => ({ n: 'bad' }) });
    expect(seen).toHaveLength(2);
  });

  it('commits started before side effects and stops on persistence failure', async () => {
    const trace: string[] = [];
    await expect(executeTools([call('a', 'x')], [tool('x', async () => {
      trace.push('execute'); return { outcome: 'succeeded', content: 'ok' };
    })], {
      signal: new AbortController().signal,
      commit: async event => { trace.push(event.type); if (event.type === 'tool.started') throw new Error('storage'); }
    })).rejects.toThrow('storage');
    expect(trace).not.toContain('execute');
  });

  it('bounds parallelism, emits progress immediately and preserves model order', async () => {
    let active = 0, max = 0;
    const completed: string[] = [];
    const x = tool('x', async (_input, ctx) => {
      max = Math.max(max, ++active);
      await new Promise(r => setTimeout(r, ctx.invocationId === '1' ? 30 : 1));
      completed.push(ctx.invocationId);
      ctx.emitProgress(ctx.invocationId);
      active--;
      return { outcome: 'succeeded', content: ctx.invocationId };
    }, 'parallel');
    const progress: unknown[] = [];
    const results = await executeTools([call('1', 'x'), call('2', 'x'), call('3', 'x')], [x], {
      signal: new AbortController().signal, maxParallel: 2, onProgress: (_id, p) => progress.push(p)
    });
    expect(max).toBe(2);
    expect(completed[0]).toBe('2');
    expect(progress).toEqual(completed);
    expect(results.map(r => r.content)).toEqual(['1', '2', '3']);
  });
});
