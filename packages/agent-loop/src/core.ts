import { aggregateUsage, errorMessage, jsonData, newId, SDKError } from './contracts.js';
import type { AgentTool, Limits, Message, ModelAdapter, ModelRequest, Observation, ToolCall, UsageRecord } from './contracts.js';
import type { PendingEvent } from './journal.js';
import { eventObject } from './journal.js';
import { timedSignal } from './lifecycle.js';
import { runModelStep } from './model.js';
import { executeTools } from './tools.js';
import type { ToolExecutionOptions } from './tools.js';
import { normalizeImageArray } from './images.js';
import { resolveContextPolicy } from './context-pressure.js';
import type { AutoContextOptions, ContextMeasurement } from './context-pressure.js';
import { AutoCompactor } from './auto-compaction.js';

export interface LoopDependencies {
  runId: string;
  model: ModelAdapter;
  modelId: string;
  limits: Readonly<Limits>;
  signal: AbortSignal;
  messages(): readonly Message[];
  prepareStep(signal: AbortSignal): Promise<{ tools: readonly AgentTool[]; messages: readonly Message[] }>;
  commit(events: PendingEvent[]): Promise<void>;
  authorize?: ToolExecutionOptions['authorize'];
  estimateCost?: ((usage: UsageRecord) => number | undefined) | undefined;
  shouldContinue?: () => boolean;
  observe?: (event: Observation) => void;
  context?: AutoContextOptions | false | undefined;
  contextRevision?: () => number;
  protectedMessageIds?: () => ReadonlySet<string>;
  previousContextUsage?: () => { request: ModelRequest; usage: UsageRecord } | undefined;
}
export interface LoopOutcome { status: 'completed' | 'stopped'; reason: string; usage: UsageRecord[] }
export class LoopExecutionError extends SDKError {
  readonly usage: readonly UsageRecord[];
  constructor(error: unknown, usage: readonly UsageRecord[]) {
    super(error instanceof SDKError ? error.code : 'LOOP_ERROR', errorMessage(error));
    this.cause = error;
    this.usage = structuredClone(usage);
  }
}

/** Portable driver. Persistence, input scheduling and capabilities are injected by its owner. */
export async function runLoop(ctx: LoopDependencies): Promise<LoopOutcome> {
  const usage: UsageRecord[] = [];
  try { return await runLoopInternal(ctx, usage); }
  catch (error) { throw new LoopExecutionError(error, usage); }
}
async function runLoopInternal(ctx: LoopDependencies, usage: UsageRecord[]): Promise<LoopOutcome> {
  const pricedBudget = ctx.limits.maxCostUsd > 0 && ctx.limits.maxCostUsd < Number.MAX_VALUE;
  if (pricedBudget && !ctx.estimateCost) throw new SDKError('COST_ESTIMATOR_REQUIRED', 'A USD budget requires a cost estimator/pricing policy');
  let usedTools = 0, attempts = 0, auxiliaryCalls = 0, storageFailure = false;
  const commit = async (events: PendingEvent[]) => {
    try { await ctx.commit(events.map(event => ({ ...event, runId: ctx.runId }))); }
    catch (error) {
      if (!(error instanceof SDKError && error.code === 'CONTEXT_CHANGED')) storageFailure = true;
      throw error;
    }
  };
  const stop = (reason: string): LoopOutcome => ({ status: 'stopped', reason, usage });
  const spendingReason = () => {
    const total = aggregateUsage(usage);
    if (pricedBudget && usage.some(record => !record.cost)) return 'budget_unverifiable';
    if (total.knownCostUsd + total.estimatedCostUsd >= ctx.limits.maxCostUsd) return 'budget_limit';
    return undefined;
  };
  const runRequest = async (request: ModelRequest, step: number) => {
    const spend = spendingReason();
    if (spend) throw new SDKError(spend.toUpperCase(), 'Run monetary budget prevents another request');
    if (attempts >= ctx.limits.maxTotalAttempts) throw new SDKError('ATTEMPT_LIMIT', 'Run attempt limit reached');
    const auxiliary = request.purpose === 'compaction';
    if (auxiliary) {
      if (auxiliaryCalls >= ctx.limits.maxAuxiliaryCalls) throw new SDKError('CONTEXT_LIMIT', 'Auxiliary request limit reached');
      auxiliaryCalls++;
    }
    const deadline = timedSignal(ctx.signal, ctx.limits.modelRequestTimeoutMs);
    const publicSummaries=new Map<string,Map<string,string>>();
    try {
      return await runModelStep(ctx.model, request, {
        signal: deadline.signal,
        maxAttempts: Math.min(ctx.limits.maxAttemptsPerStep, ctx.limits.maxTotalAttempts - attempts, pricedBudget || auxiliary ? 1 : Infinity),
        estimateCost: ctx.estimateCost,
        onAttemptStart: async attemptId => { attempts++; await commit([{ type: 'attempt.started', payload: { attemptId, step, purpose: request.purpose ?? 'main', provider: ctx.model.id, model: ctx.modelId } }]); },
        onAttempt: async attempt => {
          usage.push(attempt.usage);
          const summaries=[...(publicSummaries.get(attempt.attemptId) ?? [])].map(([id,text])=>({
            type:'reasoning.summary',payload:jsonData({id,attemptId:attempt.attemptId,text,purpose:request.purpose ?? 'main',complete:attempt.status==='succeeded'}),
          }));
          await commit([...summaries,{ type: 'attempt.settled', payload: jsonData(attempt) }]);
        },
        onObservation: event => {
          const delta=event.event as unknown as {type?:string;id?:string;delta?:string}|undefined;
          if(delta?.type==='reasoning.summary' && typeof delta.id==='string' && typeof delta.delta==='string' && typeof event.attemptId==='string'){
            const summaries=publicSummaries.get(event.attemptId) ?? new Map<string,string>();
            summaries.set(delta.id,((summaries.get(delta.id) ?? '')+delta.delta).slice(0,64000));publicSummaries.set(event.attemptId,summaries);
          }
          ctx.observe?.({ ...event, runId: ctx.runId, purpose: request.purpose ?? 'main' });
        }
      });
    } catch(error) {
      if(!storageFailure && deadline.signal.aborted && !ctx.signal.aborted){
        throw new SDKError("MODEL_REQUEST_TIMEOUT",`Model request exceeded ${ctx.limits.modelRequestTimeoutMs}ms`);
      }
      throw error;
    } finally { deadline.dispose(); }
  };
  const policy = resolveContextPolicy(ctx.context, ctx.model.contextWindowTokens, ctx.limits);
  let currentStep = 0;
  const compactor = policy ? new AutoCompactor({
    policy, signal: ctx.signal, messages: ctx.messages,
    ...(ctx.contextRevision ? { revision: ctx.contextRevision } : {}),
    ...(ctx.protectedMessageIds ? { protectedMessageIds: ctx.protectedMessageIds } : {}),
    canSummarize: () => auxiliaryCalls < ctx.limits.maxAuxiliaryCalls && attempts < ctx.limits.maxTotalAttempts && !spendingReason(),
    summarize: async request => (await runRequest(request, currentStep)).response,
    commit, isStorageFailure: () => storageFailure, observe: ctx.observe,
    blockingReason: () => spendingReason() ?? (attempts >= ctx.limits.maxTotalAttempts ? 'attempt_limit' : undefined)
  }) : undefined;
  const previous = ctx.previousContextUsage?.();
  if (compactor && previous && previous.request.model === ctx.modelId && previous.usage.provider === ctx.model.id) {
    compactor.observe(previous.usage, compactor.meter.measure(previous.request));
  }
  for (let step = 0; ; step++) {
    currentStep = step;
    ctx.signal.throwIfAborted();
    if (step >= ctx.limits.maxModelCalls) return stop('step_limit');
    if (attempts >= ctx.limits.maxTotalAttempts) return stop('attempt_limit');
    const spent = spendingReason();
    if (spent) return stop(spent);
    const prepared = await ctx.prepareStep(ctx.signal);
    const tools = [...prepared.tools];
    if (new Set(tools.map(t => t.name)).size !== tools.length) throw new SDKError('DUPLICATE_TOOL', 'Duplicate model tool names');
    const fixed = structuredClone(prepared.messages);
    let request: ModelRequest = {
      model: ctx.modelId, purpose: 'main', messages: [...fixed, ...ctx.messages()],
      tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema: structuredClone(inputSchema) })),
      maxOutputTokens: ctx.limits.maxOutputTokens
    };
    let measurement: ContextMeasurement | undefined;
    if (compactor) {
      try {
        const admitted = await compactor.prepare(request, fixed);
        request = admitted.request; measurement = admitted.measurement;
      } catch (error) {
        if (!storageFailure && !ctx.signal.aborted && error instanceof SDKError) {
          const reasons: Record<string, string> = { CONTEXT_LIMIT: 'context_limit', ATTEMPT_LIMIT: 'attempt_limit', BUDGET_LIMIT: 'budget_limit', BUDGET_UNVERIFIABLE: 'budget_unverifiable' };
          if (reasons[error.code]) return stop(reasons[error.code]!);
        }
        throw error;
      }
    }
    ctx.signal.throwIfAborted();
    const afterCompactionSpend = spendingReason();
    if (afterCompactionSpend) return stop(afterCompactionSpend);
    if (attempts >= ctx.limits.maxTotalAttempts) return stop('attempt_limit');
    await commit([{ type: 'step.started', payload: jsonData({ step, request }) }]);
    const { response } = await runRequest(request, step);
    if (compactor && measurement) compactor.observe(usage.at(-1), measurement);
    const assistant: Message = { id: newId(), role: 'assistant', content: response.text, toolCalls: response.toolCalls, ...(response.native ? { native: response.native } : {}) };
    await commit([{ type: 'message.committed', payload: jsonData({ message: assistant }) }]);
    const cost = aggregateUsage(usage);
    const budgetReason = pricedBudget && usage.some(record => !record.cost) ? 'budget_unverifiable'
      : cost.knownCostUsd + cost.estimatedCostUsd >= ctx.limits.maxCostUsd ? 'budget_limit' : undefined;
    if (budgetReason) {
      await commit(response.toolCalls.map(call => ({
        type: 'message.committed', payload: jsonData({ message: { id: newId(), role: 'tool', toolCallId: call.id, name: call.name, content: `Not dispatched: ${budgetReason}` } })
      })));
      return stop(budgetReason);
    }
    if (response.finish === 'length' || response.finish === 'content_filter') {
      // Keep replay protocol-valid without ever executing truncated calls.
      await commit(response.toolCalls.map(call => ({
        type: 'message.committed', payload: jsonData({ message: { id: newId(), role: 'tool', toolCallId: call.id, name: call.name, content: 'Not executed: the model reply was truncated or filtered.' } })
      })));
      return stop(response.finish === 'length' ? 'output_limit' : 'content_filter');
    }
    if (!response.toolCalls.length) {
      await commit([{ type: 'step.settled', payload: { step } }]);
      if (ctx.shouldContinue?.()) continue;
      return { status: 'completed', reason: 'model_stop', usage };
    }
    const calls: ToolCall[] = response.toolCalls.map(call => ({ ...call, id: `inv_${newId().replaceAll('-', '')}` }));
    const originals = new Map(calls.map((call, i) => [call.id, response.toolCalls[i]!]));
    const results = await executeTools(calls, tools, {
      signal: ctx.signal, runId: ctx.runId, maxParallel: ctx.limits.maxParallelTools,
      timeoutMs: ctx.limits.toolTimeoutMs, maxCalls: Math.max(0, ctx.limits.maxToolCalls - usedTools),
      ...(ctx.authorize ? { authorize: ctx.authorize } : {}),
      commit: async event => {
        const started = event.type === 'tool.started' ? eventObject(event.payload) : undefined;
        const events = [{
          ...event,
          ...(started ? { payload: jsonData({ ...started, providerCallId: originals.get(String(started.invocationId))?.id }) } : {})
        }];
        if (event.type === 'tool.settled') {
          const p = eventObject(event.payload), original = originals.get(String(p.invocationId))!;
          const images = p.images !== undefined ? normalizeImageArray(p.images) : [];
          const content = images.length ? [...(p.content ? [{ type: 'text', text: String(p.content) }] : []), ...images] : String(p.content);
          events.push({
            type: 'message.committed',
            payload: jsonData({ message: { id: newId(), role: 'tool', content, toolCallId: original.id, name: original.name } })
          });
        }
        await commit(events);
      },
      onProgress: (id, value) => ctx.observe?.({ type: 'tool.progress', runId: ctx.runId, invocationId: id, value })
    });
    usedTools += calls.length;
    await commit([{ type: 'step.settled', payload: { step } }]);
    ctx.signal.throwIfAborted();
    if (results.some(result => result.outcome === 'unknown')) return stop('recovery_required');
    if (usedTools >= ctx.limits.maxToolCalls) return stop('tool_limit');
  }
}

export * from './contracts.js';
export { ResponseAccumulator, parseSSE, runModelStep } from './model.js';
export { executeTools, defineTool } from './tools.js';
export { RunScope } from './lifecycle.js';
export * from './images.js';
export { ContextMeter, estimateRequestTokens, resolveContextPolicy } from './context-pressure.js';
export type { AutoContextOptions, TokenEstimator } from './context-pressure.js';
