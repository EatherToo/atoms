import { describe, expect, it } from 'vitest';
import { createMemoryJournal } from './journal.js';
import type { JournalStore } from './journal.js';
import { createSession, openSession } from './session.js';
import type { SessionServices } from './session.js';
import { messageText } from './images.js';
import type { AgentTool, Message, ModelAdapter, ModelRequest } from './contracts.js';

const policy = () => ({
  contextWindowTokens: 2000, safetyMarginTokens: 0, triggerRatio: 0.8, targetRatio: 0.5,
  keepRecentGroups: 1, summaryMaxOutputTokens: 100,
  estimateTokens: (request: ModelRequest) => request.messages.reduce((n, m) => n + messageText(m.content).length, 0) + request.tools.length * 100
});
async function seed(store: JournalStore, id: string, size = 1600): Promise<void> {
  const writer = await store.openWriter(id);
  await writer.commit({ commandId: 'seed', expectedSequence: 0, events: [
    { type: 'message.committed', runId: 'previous', payload: { message: { id: 'old-user', role: 'user', content: 'previous question' } } },
    { type: 'message.committed', runId: 'previous', payload: { message: { id: 'old-answer', role: 'assistant', content: 'x'.repeat(size) } } }
  ] });
  await writer.close();
}
function modelWithSummary(requests: ModelRequest[], summary = 'Earlier work is complete.'): ModelAdapter {
  return { id: 'test', async *stream(request) {
    requests.push(structuredClone(request));
    if (request.purpose === 'compaction') {
      yield { type: 'text', delta: summary };
      yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 10 } };
    } else { yield { type: 'text', delta: 'done' }; yield { type: 'usage', usage: { inputTokens: 20, outputTokens: 2 } }; }
    yield { type: 'finish', reason: 'stop' };
  } };
}

describe('automatic token-pressure compaction', () => {
  it('uses adapter window metadata when the Session only customizes the context policy', async () => {
    const journal = createMemoryJournal(), requests: ModelRequest[] = [];
    await seed(journal, 'metadata');
    const { contextWindowTokens: _window, ...context } = policy();
    const session = await openSession({
      sessionId: 'metadata', journal, model: { ...modelWithSummary(requests), contextWindowTokens: 2000 },
      modelId: 'm', limits: { maxOutputTokens: 100 }, context
    });
    try {
      expect((await (await session.start({ text: 'goal' })).result).status).toBe('completed');
      expect(requests.map(r => r.purpose)).toEqual(['compaction', 'main']);
    } finally { await session.close(); }
  });

  it('uses observed context usage from a previous Run instead of resetting pressure at every send', async () => {
    let calls = 0;
    const model: ModelAdapter = { id: 'calibrated', async *stream() {
      calls++;
      yield { type: 'text', delta: 'a'.repeat(600) };
      yield { type: 'usage', usage: { inputTokens: 1000, outputTokens: 1, contextTokens: 1000 } };
      yield { type: 'finish', reason: 'stop' };
    } };
    const session = await createSession({ model, modelId: 'm', limits: { maxOutputTokens: 100 }, context: policy() });
    try {
      await (await session.start({ text: 'goal' })).result;
      const result = await (await session.start({ text: 'followup' })).result;
      expect(result.reason).toBe('context_limit');
      expect(calls).toBe(1);
    } finally { await session.close(); }
  });

  it('bounds repeated pressure episodes and never recursively requests summaries', async () => {
    const journal = createMemoryJournal(), requests: ModelRequest[] = [];
    await seed(journal, 'bounded');
    let main = 0;
    const model: ModelAdapter = { id: 'test', async *stream(request) {
      requests.push(request);
      if (request.purpose === 'compaction') { yield { type: 'text', delta: 'Earlier work.' }; yield { type: 'finish', reason: 'stop' }; return; }
      main++;
      yield { type: 'text', delta: 'a'.repeat(300) };
      yield { type: 'tool.start', id: `t${main}`, name: 'read' };
      yield { type: 'tool.delta', id: `t${main}`, delta: '{}' };
      yield { type: 'finish', reason: 'tool_calls' };
    } };
    const tool: AgentTool = { name: 'read', description: 'read', inputSchema: { type: 'object' }, effect: 'read', execution: 'exclusive',
      async execute() { return { outcome: 'succeeded', content: 'r'.repeat(500) }; } };
    const session = await openSession({
      sessionId: 'bounded', journal, model, modelId: 'm', tools: [tool],
      limits: { maxOutputTokens: 100 }, context: { ...policy(), maxCompactionsPerRun: 1 }
    });
    try {
      const result = await (await session.start({ text: 'goal' })).result;
      expect(result.reason).toBe('context_limit');
      expect(requests.filter(r => r.purpose === 'compaction')).toHaveLength(1);
      expect(main).toBe(3);
    } finally { await session.close(); }
  });

  it('prioritizes an unverifiable monetary budget over an invalid summary', async () => {
    const journal = createMemoryJournal(), requests: ModelRequest[] = [];
    await seed(journal, 'unknown-summary-cost');
    const model: ModelAdapter = { id: 'test', async *stream(request) {
      requests.push(request); yield { type: 'text', delta: 'partial' }; yield { type: 'finish', reason: 'length' };
    } };
    const session = await openSession({
      sessionId: 'unknown-summary-cost', journal, model, modelId: 'm',
      limits: { maxOutputTokens: 100, maxCostUsd: 0.01 }, estimateCost: () => undefined, context: policy()
    });
    try {
      const result = await (await session.start({ text: 'goal' })).result;
      expect(result.reason).toBe('budget_unverifiable');
      expect(requests.map(r => r.purpose)).toEqual(['compaction']);
      expect((await journal.read('unknown-summary-cost')).some(e => e.type === 'context.compacted')).toBe(false);
    } finally { await session.close(); }
  });

  it('preserves actual auxiliary usage when its durable settlement fails', async () => {
    const memory = createMemoryJournal(), requests: ModelRequest[] = [];
    await seed(memory, 'summary-storage-failure');
    const journal: JournalStore = {
      read: id => memory.read(id),
      async openWriter(id) {
        const writer = await memory.openWriter(id);
        return { ...writer, async commit(command) {
          if (command.events.some(e => e.type === 'attempt.settled')) throw new Error('disk full');
          return writer.commit(command);
        } };
      }
    };
    const session = await openSession({ sessionId: 'summary-storage-failure', journal, model: modelWithSummary(requests), modelId: 'm', limits: { maxOutputTokens: 100 }, context: policy() });
    try {
      const result = await (await session.start({ text: 'goal' })).result;
      expect(result).toMatchObject({ status: 'failed', reason: 'storage_error', durability: 'uncertain' });
      expect(result.usage).toMatchObject({ attempts: 1, inputTokensKnown: 100, outputTokensKnown: 10 });
      expect(requests.map(r => r.purpose)).toEqual(['compaction']);
      expect((await memory.read('summary-storage-failure')).some(e => e.type === 'context.compacted')).toBe(false);
    } finally { await session.close(); }
  });
  it('does not request a summary at low pressure', async () => {
    const requests: ModelRequest[] = [];
    const session = await createSession({ model: modelWithSummary(requests), modelId: 'm', limits: { maxOutputTokens: 100 }, context: policy() });
    try {
      await (await session.start({ text: 'hello' })).result;
      expect(requests.map(r => r.purpose)).toEqual(['main']);
    } finally { await session.close(); }
  });

  it('automatically compacts old history, protects the new goal, bills the summary and replays it', async () => {
    const journal = createMemoryJournal(), requests: ModelRequest[] = [];
    await seed(journal, 'auto');
    const session = await openSession({ sessionId: 'auto', journal, model: modelWithSummary(requests), modelId: 'm', limits: { maxOutputTokens: 100 }, context: policy() });
    try {
      const result = await (await session.start({ text: 'current goal stays verbatim' })).result;
      expect(result.status).toBe('completed');
      expect(requests.map(r => r.purpose)).toEqual(['compaction', 'main']);
      expect(result.usage).toMatchObject({ attempts: 2, inputTokensKnown: 120, outputTokensKnown: 12 });
      expect(requests[1]!.messages.some(m => m.content === 'current goal stays verbatim')).toBe(true);
      const events = await journal.read('auto');
      const compacted = events.find(e => e.type === 'context.compacted');
      expect(compacted).toBeDefined();
      expect(events.findIndex(e => e.type === 'context.compacted')).toBeLessThan(events.findIndex(e => e.type === 'step.started'));
      expect(session.snapshot().usage.some(u => u.purpose === 'compaction')).toBe(true);
      const projected = session.snapshot().messages;
      await session.close();
      const restored = await openSession({ sessionId: 'auto', journal, model: modelWithSummary([]), modelId: 'm', limits: { maxOutputTokens: 100 }, context: policy() });
      try { expect(restored.snapshot().messages).toEqual(projected); } finally { await restored.close(); }
    } finally { await session.close(); }
  });

  it('compacts older tool steps within one long Run without losing its original user requirement', async () => {
    const requests: ModelRequest[] = [];
    let mainCalls = 0;
    const model: ModelAdapter = { id: 'test', async *stream(request) {
      requests.push(structuredClone(request));
      if (request.purpose === 'compaction') { yield { type: 'text', delta: 'Earlier tool work.' }; yield { type: 'finish', reason: 'stop' }; return; }
      if (mainCalls++ < 2) {
        yield { type: 'text', delta: 'a'.repeat(300) };
        yield { type: 'tool.start', id: `t-${mainCalls}`, name: 'read' };
        yield { type: 'tool.delta', id: `t-${mainCalls}`, delta: '{}' };
        yield { type: 'finish', reason: 'tool_calls' };
      } else { yield { type: 'text', delta: 'done' }; yield { type: 'finish', reason: 'stop' }; }
    } };
    const tool: AgentTool = { name: 'read', description: 'read', inputSchema: { type: 'object' }, effect: 'read', execution: 'exclusive',
      async execute() { return { outcome: 'succeeded', content: 'r'.repeat(500) }; } };
    const session = await createSession({ model, modelId: 'm', tools: [tool], limits: { maxOutputTokens: 100 }, context: policy() });
    try {
      const result = await (await session.start({ text: 'Keep the exact original column order.' })).result;
      expect(result.status).toBe('completed');
      expect(requests.filter(r => r.purpose === 'compaction')).toHaveLength(1);
      expect(requests.at(-1)!.messages.some(m => m.content === 'Keep the exact original column order.')).toBe(true);
      expect(session.snapshot().unresolvedInvocations).toEqual([]);
    } finally { await session.close(); }
  });

  it('rejects fixed context that cannot fit without wasting a summary or primary request', async () => {
    const requests: ModelRequest[] = [];
    const session = await createSession({
      model: modelWithSummary(requests), modelId: 'm', systemPrompt: 'fixed'.repeat(500),
      limits: { maxOutputTokens: 100 }, context: policy()
    });
    try {
      const result = await (await session.start({ text: 'goal' })).result;
      expect(result.reason).toBe('context_limit');
      expect(requests).toHaveLength(0);
    } finally { await session.close(); }
  });

  it('preserves original history when the summary is truncated or fails to reduce pressure', async () => {
    for (const mode of ['length', 'unchanged'] as const) {
      const journal = createMemoryJournal(), requests: ModelRequest[] = [];
      await seed(journal, mode);
      const model: ModelAdapter = { id: 'test', async *stream(request) {
        requests.push(request);
        yield { type: 'text', delta: mode === 'unchanged' ? 'x'.repeat(1800) : 'partial' };
        yield { type: 'finish', reason: mode === 'length' ? 'length' : 'stop' };
      } };
      const session = await openSession({ sessionId: mode, journal, model, modelId: 'm', limits: { maxOutputTokens: 100 }, context: policy() });
      try {
        const result = await (await session.start({ text: 'goal' })).result;
        expect(result.reason).toBe('context_limit');
        expect(requests).toHaveLength(1);
        expect((await journal.read(mode)).some(e => e.type === 'context.compacted')).toBe(false);
        expect(session.snapshot().messages.some(m => m.id === 'old-answer')).toBe(true);
      } finally { await session.close(); }
    }
  });

  it('uses hard admission rather than repeatedly summarizing when auxiliary calls are disabled', async () => {
    for (const size of [1600, 2200]) {
      const journal = createMemoryJournal(), requests: ModelRequest[] = [];
      await seed(journal, `no-aux-${size}`, size);
      const session = await openSession({ sessionId: `no-aux-${size}`, journal, model: modelWithSummary(requests), modelId: 'm',
        limits: { maxOutputTokens: 100, maxAuxiliaryCalls: 0 }, context: policy() });
      try {
        const result = await (await session.start({ text: 'goal' })).result;
        expect(requests.filter(r => r.purpose === 'compaction')).toHaveLength(0);
        expect(result.reason).toBe(size === 1600 ? 'model_stop' : 'context_limit');
      } finally { await session.close(); }
    }
  });

  it('charges summary attempts against the total request limit and USD budget before primary dispatch', async () => {
    for (const mode of ['attempts', 'cost'] as const) {
      const journal = createMemoryJournal(), requests: ModelRequest[] = [];
      await seed(journal, mode);
      const session = await openSession({
        sessionId: mode, journal, model: modelWithSummary(requests), modelId: 'm',
        limits: { maxOutputTokens: 100, ...(mode === 'attempts' ? { maxTotalAttempts: 1 } : { maxCostUsd: 0.01 }) },
        ...(mode === 'cost' ? { estimateCost: () => 0.02 } : {}), context: policy()
      });
      try {
        const result = await (await session.start({ text: 'goal' })).result;
        expect(result.reason).toBe(mode === 'attempts' ? 'attempt_limit' : 'budget_limit');
        expect(requests.map(r => r.purpose)).toEqual(['compaction']);
        expect(result.usage.attempts).toBe(1);
      } finally { await session.close(); }
    }
  });

  it('cancels a live summary without making a main request or committing a fake replacement', async () => {
    const journal = createMemoryJournal();
    await seed(journal, 'cancel');
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const requests: ModelRequest[] = [];
    const model: ModelAdapter = { id: 'test', async *stream(request, signal) {
      requests.push(request); started();
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      signal.throwIfAborted();
    } };
    const session = await openSession({ sessionId: 'cancel', journal, model, modelId: 'm', limits: { maxOutputTokens: 100 }, context: policy() });
    try {
      const run = await session.start({ text: 'goal' });
      await ready; run.cancel();
      expect((await run.result).status).toBe('cancelled');
      expect(requests.map(r => r.purpose)).toEqual(['compaction']);
      expect((await journal.read('cancel')).some(e => e.type === 'context.compacted')).toBe(false);
    } finally { await session.close(); }
  });

  it('does not overwrite real concurrent context changes with a stale summary', async () => {
    const journal = createMemoryJournal();
    await seed(journal, 'revision');
    let services!: SessionServices, entered!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    const model: ModelAdapter = { id: 'test', async *stream(request) {
      if (request.purpose === 'compaction') { entered(); await gate; }
      yield { type: 'text', delta: 'summary' }; yield { type: 'finish', reason: 'stop' };
    } };
    const session = await openSession({
      sessionId: 'revision', journal, model, modelId: 'm', limits: { maxOutputTokens: 100 }, context: policy(),
      extensions: [{ async setup(value) { services = value; } }]
    });
    try {
      const run = await session.start({ text: 'goal' });
      await ready;
      await services.commit([{ type: 'message.committed', payload: { message: { id: 'concurrent', role: 'user', content: 'new requirement' } } }]);
      release();
      expect((await run.result).reason).toBe('context_limit');
      expect(session.snapshot().messages.some(m => m.id === 'concurrent')).toBe(true);
      expect((await journal.read('revision')).some(e => e.type === 'context.compacted')).toBe(false);
    } finally { release(); await session.close(); }
  });
});
