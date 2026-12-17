import { describe, expect, it } from 'vitest';
import { createSession, openSession } from './session.js';
import { createMemoryJournal } from './journal.js';
import type { AgentTool, ModelAdapter, ModelEvent, ModelRequest } from './contracts.js';

const scripted = (steps: ModelEvent[][]): ModelAdapter => ({
  id: 'test', async *stream() { const step = steps.shift(); if (!step) throw new Error('Unexpected model call'); yield* step; }
});
const text = (value: string): ModelEvent[] => [
  { type: 'text', delta: value }, { type: 'usage', usage: { inputTokens: 10, outputTokens: 2 } }, { type: 'finish', reason: 'stop' }
];
const call = (): ModelEvent[] => [
  { type: 'tool.start', id: 'call', name: 'read' }, { type: 'tool.delta', id: 'call', delta: '{}' },
  { type: 'usage', usage: { inputTokens: 20, outputTokens: 3 } }, { type: 'finish', reason: 'tool_calls' }
];
const read: AgentTool = { name: 'read', description: 'read', inputSchema: { type: 'object' }, effect: 'read', execution: 'exclusive', async execute() { return { outcome: 'succeeded', content: 'contents' }; } };

describe('durable agent sessions', () => {
  it('requires pricing for a USD budget and stops before another priced request', async () => {
    await expect(createSession({ model: scripted([]), modelId: 'm', limits: { maxCostUsd: 0.01 } })).rejects.toThrow(/cost|pricing|estimator/i);
    let requests = 0;
    const model: ModelAdapter = { id: 'test', async *stream() { requests++; yield* call(); } };
    const session = await createSession({
      model, modelId: 'm', tools: [read], limits: { maxCostUsd: 0.01 },
      estimateCost: () => 0.02
    });
    const result = await (await session.start({ text: 'priced' })).result;
    expect(result.reason).toBe('budget_limit');
    expect(result.usage.estimatedCostUsd).toBe(0.02);
    expect(requests).toBe(1);
    await session.close();
  });
  it('stops on unknown external effects instead of issuing another model request that may repeat them', async () => {
    let modelCalls = 0;
    const model: ModelAdapter = { id: 'test', async *stream() { modelCalls++; yield* call(); } };
    const session = await createSession({
      model, modelId: 'm', authorize: async () => true,
      tools: [{ ...read, effect: 'external', async execute() { throw new Error('connection lost after dispatch'); } }]
    });
    const result = await (await session.start({ text: 'execute once' })).result;
    expect(result.reason).toBe('recovery_required');
    expect(modelCalls).toBe(1);
    expect(result.unresolvedInvocations).toHaveLength(1);
    await session.close();
  });

  it('repairs unanswered model tool calls without deleting their side-effect history', async () => {
    const journal = createMemoryJournal();
    const writer = await journal.openWriter('repair-pairs');
    await writer.commit({ commandId: 'seed', expectedSequence: 0, events: [
      { type: 'run.started', runId: 'old', payload: {} },
      { type: 'message.committed', runId: 'old', payload: { message: { role: 'assistant', content: '', toolCalls: [{ id: 'provider-call', name: 'read', arguments: { status: 'valid', value: {} } }] } } },
      { type: 'tool.started', runId: 'old', payload: { invocationId: 'inv-old', providerCallId: 'provider-call' } }
    ] });
    await writer.close();
    const model = scripted([text('reconciled')]);
    const session = await openSession({ sessionId: 'repair-pairs', journal, model, modelId: 'm' });
    expect(session.snapshot().messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 'provider-call' });
    await session.reconcile('inv-old', 'succeeded', 'Confirmed existing output');
    expect((await (await session.start({ text: 'continue safely' })).result).status).toBe('completed');
    expect(session.snapshot().messages.some(m => m.content.includes('Confirmed existing output'))).toBe(true);
    await session.close();
  });
  it('deduplicates a client request ID rather than performing the same intent twice', async () => {
    const session = await createSession({ model: scripted([text('once')]), modelId: 'm' });
    const first = await session.start({ text: 'intent', clientRequestId: 'request-1' });
    await first.result;
    const duplicate = await session.start({ text: 'intent', clientRequestId: 'request-1' });
    expect(duplicate.id).toBe(first.id);
    await expect(session.start({ text: 'changed', clientRequestId: 'request-1' })).rejects.toThrow();
    await session.close();
  });

  it('cancels observer consumption without cancelling the owned run', async () => {
    const session = await createSession({ model: scripted([text('done')]), modelId: 'm' });
    const run = await session.start({ text: 'go' });
    const observer = run.events[Symbol.asyncIterator]();
    await observer.return?.();
    expect((await run.result).status).toBe('completed');
    await session.close();
  });
  it('runs model-tool-model and totals every request before completing', async () => {
    const session = await createSession({ model: scripted([call(), text('done')]), modelId: 'm', tools: [read] });
    const run = await session.start({ text: 'read file' });
    const result = await run.result;
    expect(result).toMatchObject({ status: 'completed', reason: 'model_stop', durability: 'committed', cleanup: 'complete' });
    expect(result.usage).toMatchObject({ inputTokensKnown: 30, outputTokensKnown: 5 });
    expect(session.snapshot().messages.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    await session.close();
  });

  it('reports the actual model limit after executing the last permitted tool batch', async () => {
    const session = await createSession({ model: scripted([call()]), modelId: 'm', tools: [read], limits: { maxModelCalls: 1 } });
    const result = await (await session.start({ text: 'go' })).result;
    expect(result.reason).toBe('step_limit');
    expect(session.snapshot().messages.at(-1)?.role).toBe('tool');
    await session.close();
  });

  it('does not execute tools from truncated model responses', async () => {
    let calls = 0;
    const model = scripted([[...call().slice(0, -1), { type: 'finish', reason: 'length' }]]);
    const session = await createSession({ model, modelId: 'm', tools: [{ ...read, async execute() { calls++; return { outcome: 'succeeded', content: 'bad' }; } }] });
    expect((await (await session.start({ text: 'go' })).result).reason).toBe('output_limit');
    expect(calls).toBe(0);
    await session.close();
  });

  it('cancels authorization waits and closes idempotently', async () => {
    const session = await createSession({ model: scripted([call()]), modelId: 'm', tools: [read], authorize: 'ask' });
    const run = await session.start({ text: 'go' });
    await session.whenInteraction();
    expect(session.snapshot().interactions).toHaveLength(1);
    await Promise.all([session.close(), session.close()]);
    expect((await run.result).status).toBe('cancelled');
    await expect(session.start({ text: 'late' })).rejects.toThrow();
  });

  it('accepts steering only at the next step and rejects concurrent starts', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const requests: ModelRequest[] = [];
    let n = 0;
    const model: ModelAdapter = { id: 'test', async *stream(request) {
      requests.push(structuredClone(request)); n++;
      if (n === 1) { await gate; yield* call(); } else yield* text('ok');
    } };
    const session = await createSession({ model, modelId: 'm', tools: [read] });
    const run = await session.start({ text: 'first' });
    await expect(session.start({ text: 'concurrent' })).rejects.toThrow();
    await session.steer({ text: 'keep original order' });
    release();
    await run.result;
    expect(requests[0]!.messages.some(m => m.content === 'keep original order')).toBe(false);
    expect(requests[1]!.messages.some(m => m.content === 'keep original order')).toBe(true);
    await session.close();
  });

  it('restores committed history and refuses to repeat unknown effects', async () => {
    const store = createMemoryJournal();
    const writer = await store.openWriter('recover');
    await writer.commit({ commandId: 'seed', expectedSequence: 0, events: [
      { type: 'run.started', runId: 'old', payload: {} },
      { type: 'tool.started', runId: 'old', payload: { invocationId: 'unknown' } }
    ] });
    await writer.close();
    const session = await openSession({ sessionId: 'recover', journal: store, model: scripted([]), modelId: 'm' });
    expect(session.snapshot().unresolvedInvocations).toEqual(['unknown']);
    await expect(session.start({ text: 'repeat' })).rejects.toThrow(/unknown|reconcil/i);
    await session.close();
  });

  it('does not retry or dispatch effects after a journal commit fails', async () => {
    const memory = createMemoryJournal();
    let modelCalls = 0;
    const session = await createSession({ modelId: 'm', model: { id: 'test', async *stream() { modelCalls++; yield* text('ok'); } },
      journal: {
        read: id => memory.read(id),
        async openWriter(id) {
          const writer = await memory.openWriter(id);
          return { ...writer, async commit(command) {
            if (command.events.some(e => e.type === 'attempt.settled')) throw new Error('disk full');
            return writer.commit(command);
          } };
        }
      }
    });
    const result = await (await session.start({ text: 'go' })).result;
    expect(result).toMatchObject({ status: 'failed', reason: 'storage_error', durability: 'uncertain' });
    expect(modelCalls).toBe(1);
    await session.close();
  });
});
