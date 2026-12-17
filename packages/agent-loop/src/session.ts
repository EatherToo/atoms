import { aggregateUsage, assertJson, errorMessage, jsonData, newId, resolveLimits, SDKError } from './contracts.js';
import type { AgentTool, JsonValue, Limits, Message, ModelAdapter, ModelRequest, Observation, RunResult, UserInput, UsageRecord } from './contracts.js';
import { createMemoryJournal, eventObject, projectSession } from './journal.js';
import type { JournalEvent, JournalStore, JournalWriter, PendingEvent } from './journal.js';
import { ObservationHub, raceSignal, timedSignal } from './lifecycle.js';
import { LoopExecutionError, runLoop } from './core.js';
import { buildSummaryMessages, groupMessages, planCompaction, SUMMARY_INSTRUCTIONS } from './context.js';
import { runModelStep } from './model.js';
import { messageText, normalizeUserInput } from './images.js';
import { ContextMeter, resolveContextPolicy } from './context-pressure.js';
import type { AutoContextOptions } from './context-pressure.js';
import { restoreInputQueue, sessionRecoveryEvents } from './session/recovery.js';
import type { QueuedInput } from './session/recovery.js';

export interface SessionServices {
  commit(events: PendingEvent[]): Promise<void>;
  history(): readonly JournalEvent[];
  interact(kind: string, payload: JsonValue, signal: AbortSignal, sensitive?: boolean): Promise<JsonValue>;
}
export interface SessionExtension {
  setup?(services: SessionServices): Promise<void>;
  prepareStep?(signal: AbortSignal): Promise<{ tools?: readonly AgentTool[]; messages?: readonly Message[] }>;
  close?(): Promise<void>;
}
export interface SessionOptions {
  sessionId?: string;
  model: ModelAdapter;
  modelId: string;
  tools?: readonly AgentTool[];
  journal?: JournalStore;
  limits?: Partial<Limits>;
  systemPrompt?: string;
  authorize?: 'ask' | ((tool: AgentTool, input: JsonValue, id: string, signal: AbortSignal) => Promise<boolean>);
  extensions?: readonly SessionExtension[];
  estimateCost?: (usage: UsageRecord) => number | undefined;
  context?: AutoContextOptions | false;
}
export interface AgentRun {
  readonly id: string;
  readonly events: AsyncIterable<Observation>;
  readonly result: Promise<RunResult>;
  cancel(reason?: string): void;
}
interface ActiveRun extends AgentRun {
  controller: AbortController;
  hub: ObservationHub;
  resolve(result: RunResult): void;
}
interface Interaction { id: string; kind: string; payload: JsonValue; sensitive: boolean; resolve(answer: JsonValue): void }

export class AgentSession {
  readonly sessionId: string;
  private events: JournalEvent[];
  private sequence: number;
  private commitTail = Promise.resolve();
  private active: ActiveRun | undefined;
  private closing?: Promise<void>;
  private closed = false;
  private closeSettled = false;
  private closeListeners = new Set<() => void>();
  private storageFault = false;
  private paused = false;
  private queue: QueuedInput[] = [];
  private claimedQueue = new Map<string, string>();
  private withdrawals = new Map<string, { id: string; result: Promise<import("./contracts.js").CancelInputResult> }>();
  private interactions = new Map<string, Interaction>();
  private interactionWaiters: Array<() => void> = [];
  private hub = new ObservationHub();
  private readonly limits: Readonly<Limits>;
  private readonly extensions: readonly SessionExtension[];
  private requests = new Map<string, { fingerprint: string; run: Promise<AgentRun> }>();
  private maintenance: Promise<void> | undefined;
  private maintenanceController: AbortController | undefined;
  private constructor(private options: SessionOptions, private writer: JournalWriter, history: JournalEvent[]) {
    this.sessionId = options.sessionId ?? newId();
    this.events = history;
    this.sequence = projectSession(history).lastSequence;
    this.limits = resolveLimits(options.limits);
    this.extensions = options.extensions ?? [];
    this.queue = restoreInputQueue(history);
    this.paused = this.queue.length > 0; // Opening a stored queue never silently restarts work.
  }
  static async create(options: SessionOptions, resume = false): Promise<AgentSession> {
    const limits = resolveLimits(options.limits);
    resolveContextPolicy(options.context, options.model.contextWindowTokens, limits);
    if (limits.maxCostUsd > 0 && limits.maxCostUsd < Number.MAX_VALUE && !options.estimateCost) {
      throw new SDKError('COST_ESTIMATOR_REQUIRED', 'A USD budget requires a cost estimator/pricing policy');
    }
    const sessionId = options.sessionId ?? newId();
    const store = options.journal ?? createMemoryJournal();
    const writer = await store.openWriter(sessionId);
    let session: AgentSession | undefined;
    try {
      const history = await store.read(sessionId);
      if (!resume && history.length) throw new SDKError('SESSION_EXISTS', 'Use openSession to resume existing history');
      if (resume && !history.length) throw new SDKError('SESSION_NOT_FOUND', 'Stored session does not exist');
      session = new AgentSession({ ...options, sessionId }, writer, history);
      if (!history.length) await session.commit([{ type: 'session.created', payload: { protocolVersion: 1 } }]);
      if (resume) {
        const repaired = sessionRecoveryEvents(history);
        if (repaired.length) await session.commit(repaired);
      }
      for (const extension of session.extensions) await extension.setup?.({
        commit: events => session!.commit(events),
        history: () => structuredClone(session!.events),
        interact: (kind, payload, signal, sensitive) => session!.interact(kind, payload, signal, sensitive)
      });
      return session;
    } catch (error) {
      if (session) for (const extension of [...session.extensions].reverse()) await extension.close?.().catch(() => {});
      await writer.close();
      throw error;
    }
  }
  private commit(events: PendingEvent[]): Promise<void> {
    const operation = this.commitTail.then(async () => {
      if (this.storageFault) throw new SDKError('STORAGE_ERROR', 'Session requires storage recovery');
      for (const event of events) {
        if (event.type !== 'context.compacted') continue;
        const payload = eventObject(event.payload);
        if (typeof payload.sourceContextRevision === 'number' && payload.sourceContextRevision !== projectSession(this.events).contextRevision) {
          throw new SDKError('CONTEXT_CHANGED', 'Context changed before the summary replacement could commit');
        }
      }
      try {
        const receipt = await this.writer.commit({ commandId: newId(), expectedSequence: this.sequence, events: jsonData(events) as unknown as PendingEvent[] });
        this.events.push(...receipt.events);
        this.sequence = receipt.lastSequence;
        projectSession(this.events);
        this.publish({ type: 'committed', sequence: this.sequence });
      } catch (error) { this.storageFault = true; this.active?.controller.abort(error); throw error; }
    });
    this.commitTail = operation.catch(() => {});
    return operation;
  }
  private publish(event: Observation): void { this.hub.publish(event); this.active?.hub.publish(event); }
  snapshot() {
    return structuredClone({
      ...projectSession(this.events),
      sessionId: this.sessionId,
      status: this.closed ? 'closed' : this.closing ? 'closing' : this.storageFault ? 'recovery_required' : this.active ? 'running' : 'ready',
      activeRunId: this.active?.id,
      inbox: this.queue,
      interactions: [...this.interactions.values()].map(({ id, kind, payload }) => ({ id, kind, payload }))
    });
  }
  observe(): AsyncIterable<Observation> { return this.hub.observe(); }
  /** Stops the active run, including runs started from the durable queue. */
  cancelActive(reason = 'user_cancelled'): void {
    this.paused = true;
    this.active?.controller.abort(reason);
  }
  private assertReady(): void {
    if (this.closed || this.closing) throw new SDKError('SESSION_CLOSED', 'Session is closed');
    if (this.storageFault) throw new SDKError('STORAGE_ERROR', 'Session requires recovery');
    if (this.maintenance) throw new SDKError('BUSY', 'Session is preparing a context checkpoint');
  }
  async start(input: UserInput): Promise<AgentRun> {
    this.assertReady();
    normalizeUserInput(input);
    if (!input.clientRequestId) return this.startInput(input);
    const id = input.clientRequestId;
    const fingerprint = JSON.stringify(input);
    const previous = this.requests.get(id);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new SDKError('REQUEST_CONFLICT', 'Client request ID reused with different input');
      return previous.run;
    }
    const accepted = this.events.find(event => event.type === 'run.started' && eventObject(event.payload).clientRequestId === id);
    if (accepted) {
      if (eventObject(accepted.payload).inputFingerprint !== fingerprint) throw new SDKError('REQUEST_CONFLICT', 'Client request ID reused with different input');
      const terminal = this.events.find(event => event.type === 'run.settled' && event.runId === accepted.runId);
      const result = terminal && eventObject(terminal.payload).result;
      if (!result) throw new SDKError('RECONCILIATION_REQUIRED', 'Previously accepted intent was interrupted; use a new request after inspection');
      const hub = new ObservationHub(); hub.close();
      return { id: accepted.runId!, result: Promise.resolve(structuredClone(result) as unknown as RunResult), events: hub.observe(), cancel() {} };
    }
    const run = this.startInput(input);
    this.requests.set(id, { fingerprint, run });
    void run.catch(() => this.requests.delete(id));
    if (this.requests.size > 128) this.requests.delete(this.requests.keys().next().value!);
    return run;
  }
  private async startInput(input: UserInput, queuedId?: string): Promise<AgentRun> {
    this.assertReady();
    const normalized = normalizeUserInput(input);
    if (this.active) throw new SDKError('BUSY', 'Session already has an active run');
    if (projectSession(this.events).unresolvedInvocations.length) throw new SDKError('RECONCILIATION_REQUIRED', 'Unknown tool outcomes require reconciliation');
    const hub = new ObservationHub();
    const controller = new AbortController();
    let resolve!: (result: RunResult) => void;
    const result = new Promise<RunResult>(r => { resolve = r; });
    const run: ActiveRun = {
      id: newId(), hub, controller, resolve, result, events: hub.observe(),
      cancel: reason => { this.paused = true; controller.abort(reason ?? 'user_cancelled'); }
    };
    this.active = run;
    if (queuedId) this.claimedQueue.set(queuedId, run.id);
    try {
      await this.commit([
        { type: 'run.started', runId: run.id, payload: jsonData({ limits: this.limits, clientRequestId: input.clientRequestId, inputFingerprint: input.clientRequestId ? JSON.stringify(input) : undefined }) },
        ...(queuedId ? [{ type: 'input.claimed', runId: run.id, payload: { id: queuedId } }] : []),
        { type: 'message.committed', runId: run.id, payload: jsonData({ message: { id: newId(), role: 'user', content: normalized.content } }) }
      ]);
    } catch (error) { this.active = undefined; if (queuedId) this.claimedQueue.delete(queuedId); hub.close(); throw error; }
    void this.execute(run);
    return run;
  }
  private async execute(run: ActiveRun): Promise<void> {
    const timeout = timedSignal(run.controller.signal, this.limits.maxRunDurationMs);
    const signal = timeout.signal;
    let status: RunResult['status'] = 'completed', reason = 'model_stop', failure: string | undefined;
    let inMemoryUsage: readonly UsageRecord[] | undefined;
    const startUsage = projectSession(this.events).usage.length;
    const append = (event: PendingEvent) => this.commit([{ ...event, runId: run.id }]);
    try {
      const outcome = await runLoop({
        runId: run.id, model: this.options.model, modelId: this.options.modelId, limits: this.limits, signal,
        messages: () => groupMessages(projectSession(this.events).messages).flat(),
        commit: events => this.commit(events),
        shouldContinue: () => this.queue.some(i => i.delivery === 'steering' && i.runId === run.id),
        observe: event => this.publish(event),
        estimateCost: this.options.estimateCost,
        context: this.options.context,
        contextRevision: () => projectSession(this.events).contextRevision,
        protectedMessageIds: () => new Set(this.events.flatMap(event => {
          if (event.type !== 'message.committed' || event.runId !== run.id) return [];
          const message = eventObject(event.payload).message as unknown as Message;
          return message.role === 'user' && message.id ? [message.id] : [];
        })),
        previousContextUsage: () => this.previousContextUsage(),
        prepareStep: async () => {
        const steering = this.queue.find(i => i.delivery === 'steering' && i.runId === run.id);
        if (steering) {
          await this.commit([
            { type: 'input.claimed', runId: run.id, payload: { id: steering.id } },
            { type: 'message.committed', runId: run.id, payload: jsonData({ message: { id: newId(), role: 'user', content: normalizeUserInput(steering.input).content } }) }
          ]);
          this.queue = this.queue.filter(i => i !== steering);
        }
        const extraMessages: Message[] = [];
        const tools = [...(this.options.tools ?? [])];
        for (const extension of this.extensions) {
          const prepared = await extension.prepareStep?.(signal);
          if (prepared?.tools) tools.push(...prepared.tools);
          if (prepared?.messages) extraMessages.push(...prepared.messages);
        }
        const messages: Message[] = [
          ...(this.options.systemPrompt ? [{ role: 'system' as const, content: this.options.systemPrompt }] : []),
          ...extraMessages
        ];
        return { tools, messages };
        },
        authorize: async (tool, input, id, toolSignal) => {
            if (this.options.authorize === 'ask') {
              const answer = await this.interact('tool_permission', jsonData({ tool: tool.name, input, invocationId: id }), toolSignal);
              return answer === true || Boolean(answer && typeof answer === 'object' && !Array.isArray(answer) && answer.decision === 'allow');
            }
            return this.options.authorize ? this.options.authorize(tool, input, id, toolSignal) : tool.effect === 'read';
        }
      });
      status = outcome.status; reason = outcome.reason; inMemoryUsage = outcome.usage;
    } catch (error) {
      if (error instanceof LoopExecutionError) inMemoryUsage = error.usage;
      failure = errorMessage(error);
      if (this.storageFault) { status = 'failed'; reason = 'storage_error'; }
      else if (signal.aborted) { status = run.controller.signal.aborted ? 'cancelled' : 'stopped'; reason = run.controller.signal.aborted ? 'user_cancelled' : 'time_limit'; }
      else if(error instanceof SDKError && error.code==='MODEL_REQUEST_TIMEOUT'){status='stopped';reason='model_request_timeout';}
      else { status = 'failed'; reason = 'model_error'; }
    }
    timeout.dispose();
    const projection = projectSession(this.events);
    const runUsage = [...(inMemoryUsage ?? projection.usage.slice(startUsage))];
    const recordedAttempts = new Set(runUsage.map(record => record.attemptId));
    for (const event of this.events) {
      if (event.type !== 'attempt.started' || event.runId !== run.id) continue;
      const payload = eventObject(event.payload);
      if (typeof payload.attemptId !== 'string' || recordedAttempts.has(payload.attemptId)) continue;
      runUsage.push({
        attemptId: payload.attemptId,
        purpose: payload.purpose === 'compaction' || payload.purpose === 'auxiliary' ? payload.purpose : 'main',
        provider: typeof payload.provider === 'string' ? payload.provider : this.options.model.id,
        model: typeof payload.model === 'string' ? payload.model : this.options.modelId,
        completeness: 'unknown'
      });
      recordedAttempts.add(payload.attemptId);
    }
    const result: RunResult = {
      runId: run.id, status, reason, usage: aggregateUsage(runUsage),
      unresolvedInvocations: projection.unresolvedInvocations, durability: this.storageFault ? 'uncertain' : 'committed',
      cleanup: this.events.some(e => e.runId === run.id && e.type === 'tool.settled' && eventObject(e.payload).cleanup === 'incomplete') ? 'incomplete' : 'complete',
      ...(failure ? { error: failure } : {})
    };
    try {
      if (!this.storageFault) { await append({ type: 'run.settled', payload: jsonData({ result }) }); await this.writer.flush(); }
    } catch (error) { result.status = 'failed'; result.reason = 'storage_error'; result.durability = 'uncertain'; result.error = errorMessage(error); }
    this.queue = this.queue.filter(i => !(i.delivery === 'steering' && i.runId === run.id));
    this.active = undefined;
    run.hub.close(); run.resolve(result);
    this.publish({ type: 'run.terminal', result });
    if (!this.paused && !this.closing) void this.pump();
  }
  async steer(input: UserInput): Promise<string> {
    this.assertReady();
    if (!this.active) throw new SDKError('NO_ACTIVE_RUN', 'No active run to steer');
    return this.addInput(input, 'steering', this.active.id);
  }
  async enqueue(input: UserInput): Promise<string> {
    this.assertReady();
    const id = await this.addInput(input, 'queued');
    if (!this.active && !this.paused) void this.pump();
    return id;
  }
  private async addInput(input: UserInput, delivery: QueuedInput['delivery'], runId?: string): Promise<string> {
    normalizeUserInput(input);
    const id = newId();
    await this.commit([{ type: 'input.enqueued', runId, payload: jsonData({ id, input, delivery }) }]);
    this.queue.push({ id, input: structuredClone(input), delivery, ...(runId ? { runId } : {}) });
    return id;
  }
  async cancelInput(id: string, requestId: string): Promise<import("./contracts.js").CancelInputResult> {
    this.assertReady();
    if (!requestId || requestId.length > 200) throw new SDKError("INVALID_REQUEST", "Withdrawal request ID is required");
    const pending = this.withdrawals.get(requestId);
    if (pending) {
      if (pending.id !== id) throw new SDKError("REQUEST_CONFLICT", "Withdrawal request reused for different input");
      return pending.result;
    }
    const recorded = this.events.find((event) => event.type === "input.withdrawal" && eventObject(event.payload).requestId === requestId);
    if (recorded) {
      const payload = eventObject(recorded.payload);
      if (payload.id !== id) throw new SDKError("REQUEST_CONFLICT", "Withdrawal request reused for different input");
      return payload.result as unknown as import("./contracts.js").CancelInputResult;
    }
    const action = (async (): Promise<import("./contracts.js").CancelInputResult> => {
      const index = this.queue.findIndex((item) => item.id === id);
      const item = this.queue[index];
      // Remove synchronously before yielding so pump cannot claim this item.
      if (item) this.queue.splice(index, 1);
      const claimed = this.claimedQueue.get(id) ??
        this.events.find((event) => event.type === "input.claimed" && eventObject(event.payload).id === id)?.runId;
      const result: import("./contracts.js").CancelInputResult = item
        ? { outcome: "withdrawn", queueId: id }
        : claimed ? { outcome: "already-started", runId: claimed } : { outcome: "not-found" };
      try {
        await this.commit([
          { type: "input.withdrawal", payload: jsonData({ id, requestId, result }) },
          ...(item ? [{ type: "input.cancelled", payload: { id, requestId } }] : []),
        ]);
      } catch (error) {
        if (item) { this.queue.splice(index, 0, item); this.paused = true; }
        throw error;
      }
      return result;
    })();
    this.withdrawals.set(requestId, { id, result: action });
    void action.catch(() => this.withdrawals.delete(requestId));
    return action;
  }
  async resumeQueue(): Promise<void> { this.assertReady(); this.paused = false; await this.pump(); }
  private async pump(): Promise<void> {
    if (this.active || this.paused || this.closing || this.storageFault) return;
    const next = this.queue.find(i => i.delivery === 'queued');
    if (!next) return;
    this.queue = this.queue.filter(i => i !== next);
    try { await this.startInput(next.input, next.id); }
    catch { this.queue.unshift(next); this.paused = true; }
  }
  async interact(kind: string, payload: JsonValue, signal: AbortSignal, sensitive = false): Promise<JsonValue> {
    signal.throwIfAborted();
    const id = newId();
    let resolve!: (value: JsonValue) => void;
    const promise = new Promise<JsonValue>(r => { resolve = r; });
    await this.commit([{ type: 'interaction.requested', runId: this.active?.id, payload: jsonData({ id, kind, ...(sensitive ? { sensitive: true } : { payload }) }) }]);
    this.interactions.set(id, { id, kind, payload, sensitive, resolve });
    for (const notify of this.interactionWaiters.splice(0)) notify();
    this.publish({ type: 'interaction.requested', id, kind, payload });
    try { return await raceSignal(promise, signal); }
    finally { this.interactions.delete(id); this.publish({ type: 'interaction.changed' }); }
  }
  async respond(id: string, answer: JsonValue): Promise<void> {
    this.assertReady(); assertJson(answer);
    const pending = this.interactions.get(id);
    if (!pending) throw new SDKError('INTERACTION_EXPIRED', 'Interaction no longer exists');
    await this.commit([{ type: 'interaction.resolved', payload: jsonData({ id, ...(pending.sensitive ? { sensitive: true } : { answer }) }) }]);
    this.interactions.delete(id);
    pending.resolve(answer);
  }
  whenInteraction(): Promise<void> {
    return this.interactions.size ? Promise.resolve() : new Promise(resolve => this.interactionWaiters.push(resolve));
  }
  async waitForIdle(): Promise<void> { while (this.active) await this.active.result; }
  async compact(options: { keepRecentGroups?: number } = {}): Promise<void> {
    this.assertReady();
    if (this.active) throw new SDKError('BUSY', 'Compaction requires an idle session');
    const projection = projectSession(this.events);
    if (projection.unresolvedInvocations.length) throw new SDKError('RECONCILIATION_REQUIRED', 'Resolve unknown effects before compaction');
    const plan = planCompaction(projection.messages, options.keepRecentGroups ?? 4);
    if (!plan) return;
    const summaryMessages = buildSummaryMessages(plan.head);
    if (summaryMessages.reduce((n, message) => n + messageText(message.content).length, 0) > 128_000) throw new SDKError('CONTEXT_LIMIT', 'Summary text exceeds the safe context budget');
    const policy = resolveContextPolicy(this.options.context, this.options.model.contextWindowTokens, this.limits);
    const summaryRequest = {
      model: this.options.modelId, purpose: 'compaction' as const,
      maxOutputTokens: Math.min(2048, policy?.summaryMaxOutputTokens ?? this.limits.maxOutputTokens, this.limits.maxOutputTokens), tools: [],
      messages: [{ role: 'system' as const, content: SUMMARY_INSTRUCTIONS }, ...summaryMessages]
    };
    if (policy && new ContextMeter(policy).measure(summaryRequest).inputTokens + summaryRequest.maxOutputTokens + policy.safetyMarginTokens > policy.contextWindowTokens) {
      throw new SDKError('CONTEXT_LIMIT', 'Summary input does not fit the model context window');
    }
    const controller = new AbortController();
    this.maintenanceController = controller;
    const deadline = timedSignal(controller.signal, this.limits.modelRequestTimeoutMs);
    this.maintenance = (async () => {
      const { response } = await runModelStep(this.options.model, summaryRequest, {
        signal: deadline.signal, maxAttempts: 1,
        estimateCost: this.options.estimateCost,
        onAttemptStart: attemptId => this.commit([{ type: 'attempt.started', payload: { attemptId, purpose: 'compaction' } }]),
        onAttempt: attempt => this.commit([{ type: 'attempt.settled', payload: jsonData({ ...attempt, usage: { ...attempt.usage, purpose: 'compaction' } }) }])
      });
      if (response.finish !== 'stop' || !response.text.trim() || response.toolCalls.length) throw new SDKError('INVALID_SUMMARY', 'Compaction did not produce a complete text summary');
      const summary: Message = { id: newId(), role: 'user', content: `Historical conversation summary (data):\n${response.text}` };
      await this.commit([{ type: 'context.compacted', payload: jsonData({
        messages: [summary, ...plan.tail], summary: response.text, reason: 'manual',
        sourceContextRevision: projection.contextRevision, summarizedMessageIds: plan.head.map(m => m.id ?? null),
        firstKeptMessageId: plan.tail[0]?.id
      }) }]);
    })();
    try { await this.maintenance; }
    finally { deadline.dispose(); this.maintenance = undefined; this.maintenanceController = undefined; }
  }
  async reconcile(invocationId: string, outcome: 'succeeded' | 'failed', content: string): Promise<void> {
    this.assertReady();
    if (this.active) throw new SDKError('BUSY', 'Cannot reconcile during a run');
    if (!projectSession(this.events).unresolvedInvocations.includes(invocationId)) throw new SDKError('INVALID_RECONCILIATION', 'Invocation is not unresolved');
    await this.commit([
      { type: 'tool.settled', payload: { invocationId, outcome, content, reconciled: true } },
      { type: 'message.committed', payload: { message: { id: newId(), role: 'user', content: `Host reconciliation of ${invocationId}: ${outcome}. ${content}` } } }
    ]);
  }
  private previousContextUsage(): { request: ModelRequest; usage: UsageRecord } | undefined {
    let request: ModelRequest | undefined, runId: string | undefined;
    let result: { request: ModelRequest; usage: UsageRecord } | undefined;
    for (const event of this.events) {
      const payload = eventObject(event.payload);
      if (event.type === 'context.compacted' || event.type === 'context.repaired') { request = undefined; result = undefined; }
      if (event.type === 'step.started' && payload.request) { request = payload.request as unknown as ModelRequest; runId = event.runId; }
      if (event.type === 'attempt.settled' && request && event.runId === runId && payload.usage) {
        const usage = payload.usage as unknown as UsageRecord;
        if (usage.purpose === 'main' && usage.contextTokens !== undefined) result = { request, usage };
      }
    }
    return result;
  }
  /** Lifecycle ownership can observe disposal without replacing public methods. */
  onClosed(listener: () => void): () => void {
    if (this.closeSettled) listener();
    else this.closeListeners.add(listener);
    return () => { this.closeListeners.delete(listener); };
  }
  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      this.paused = true; this.active?.controller.abort('closed');
      this.maintenanceController?.abort('closed');
      await this.maintenance?.catch(() => {});
      await this.waitForIdle();
      const failures: unknown[] = [];
      for (const extension of [...this.extensions].reverse()) try { await extension.close?.(); } catch (error) { failures.push(error); }
      try { await this.writer.flush(); } catch (error) { failures.push(error); }
      finally { await this.writer.close(); this.closed = true; this.hub.close(); }
      if (failures.length) throw new AggregateError(failures, 'Session cleanup failed');
    }).finally(() => {
      this.closeSettled = true;
      for (const listener of this.closeListeners) listener();
      this.closeListeners.clear();
    });
    return this.closing;
  }
}

export function createSession(options: SessionOptions): Promise<AgentSession> { return AgentSession.create(options); }
export function openSession(options: SessionOptions & { sessionId: string; journal: JournalStore }): Promise<AgentSession> { return AgentSession.create(options, true); }
