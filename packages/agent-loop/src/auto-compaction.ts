import { jsonData, newId, SDKError } from './contracts.js';
import type { Message, ModelRequest, Observation, UsageRecord } from './contracts.js';
import type { PendingEvent } from './journal.js';
import type { ModelResponse } from './model.js';
import { buildSummaryMessages, SUMMARY_INSTRUCTIONS } from './context.js';
import {
  applyCompactionPlan, ContextMeter, planProtectedCompaction
} from './context-pressure.js';
import type { ContextMeasurement, ResolvedContextPolicy } from './context-pressure.js';

export interface CompactionDependencies {
  policy: ResolvedContextPolicy;
  signal: AbortSignal;
  messages(): readonly Message[];
  revision?(): number;
  protectedMessageIds?(): ReadonlySet<string>;
  canSummarize(): boolean;
  summarize(request: ModelRequest): Promise<ModelResponse>;
  commit(events: PendingEvent[]): Promise<void>;
  isStorageFailure(): boolean;
  blockingReason?(): string | undefined;
  observe?: ((event: Observation) => void) | undefined;
}
export class AutoCompactor {
  readonly meter: ContextMeter;
  private compactions = 0;
  constructor(private ctx: CompactionDependencies) { this.meter = new ContextMeter(ctx.policy); }
  private fail(message: string): never { throw new SDKError('CONTEXT_LIMIT', message); }
  private async skip(reason: string, request: ModelRequest, measurement: ContextMeasurement): Promise<{ request: ModelRequest; measurement: ContextMeasurement }> {
    await this.ctx.commit([{ type: 'context.compaction.skipped', payload: { reason, inputTokens: measurement.inputTokens } }]);
    if (measurement.inputTokens > this.ctx.policy.hardInputBudget) this.fail(`Context cannot fit the hard input budget (${reason})`);
    return { request, measurement };
  }
  async prepare(base: ModelRequest, fixed: readonly Message[]): Promise<{ request: ModelRequest; measurement: ContextMeasurement }> {
    const { policy } = this.ctx;
    this.ctx.signal.throwIfAborted();
    const measurement = this.meter.measure(base);
    if (measurement.inputTokens < policy.triggerTokens && measurement.inputTokens <= policy.hardInputBudget) return { request: base, measurement };
    await this.ctx.commit([{ type: 'context.pressure', payload: jsonData({
      ...measurement, hardInputBudget: policy.hardInputBudget, triggerTokens: policy.triggerTokens, targetTokens: policy.targetTokens
    }) }]);
    this.ctx.observe?.({ type: 'context.pressure', ...measurement });
    if (!policy.enabled) return this.skip('disabled', base, measurement);
    if (this.compactions >= policy.maxCompactionsPerRun || !this.ctx.canSummarize()) return this.skip('auxiliary_limit', base, measurement);

    const history = structuredClone(this.ctx.messages());
    const revision = this.ctx.revision?.();
    const fingerprint = revision === undefined ? JSON.stringify(history) : undefined;
    const plan = planProtectedCompaction(history, policy.keepRecentGroups, this.ctx.protectedMessageIds?.());
    if (!plan) return this.skip('no_history', base, measurement);
    const placeholder: Message = { id: 'pending-summary', role: 'user', content: 'Historical conversation summary (data):\n' };
    const minimum = { ...base, messages: [...fixed, ...applyCompactionPlan(plan, placeholder)] };
    const retainedTokens = this.meter.measure(minimum).inputTokens;
    if (retainedTokens >= policy.triggerTokens) return this.skip('protected_or_fixed', base, measurement);
    const targetSpace = policy.targetTokens - retainedTokens;
    const triggerSpace = policy.triggerTokens - retainedTokens;
    const summaryOutput = Math.max(1, Math.min(policy.summaryMaxOutputTokens, targetSpace > 0 ? targetSpace : triggerSpace));
    const summaryRequest: ModelRequest = {
      model: base.model, purpose: 'compaction', maxOutputTokens: summaryOutput, tools: [],
      messages: [
        { role: 'system', content: `${SUMMARY_INSTRUCTIONS}\nTarget at most ${summaryOutput} output tokens.` },
        ...buildSummaryMessages(plan.head)
      ]
    };
    const summaryEstimate = this.meter.measure(summaryRequest);
    if (summaryEstimate.inputTokens + summaryOutput + policy.safetyMarginTokens > policy.contextWindowTokens) {
      return this.skip('summary_input_limit', base, measurement);
    }
    this.compactions++;
    await this.ctx.commit([{ type: 'context.compaction.started', payload: jsonData({
      reason: 'token_pressure', sourceContextRevision: revision,
      summarizedMessageIds: plan.summarizedMessageIds, protectedMessageIds: plan.protectedMessageIds,
      beforeEstimate: measurement.inputTokens, summaryMaxOutputTokens: summaryOutput,
      summaryInstruction: summaryRequest.messages[0]?.content,
      summaryProjectionVersion: 1, model: base.model
    }) }]);
    this.ctx.observe?.({ type: 'context.compaction.started', inputTokens: measurement.inputTokens });
    try {
      const response = await this.ctx.summarize(summaryRequest);
      this.ctx.signal.throwIfAborted();
      if (response.finish !== 'stop' || !response.text.trim() || response.toolCalls.length) this.fail('Summary must be complete nonempty text without tool calls');
      if (revision !== undefined ? this.ctx.revision?.() !== revision : JSON.stringify(this.ctx.messages()) !== fingerprint) {
        this.fail('Context changed while generating a summary; the original context was preserved');
      }
      const summary: Message = { id: newId(), role: 'user', content: `Historical conversation summary (data):\n${response.text}` };
      const messages = applyCompactionPlan(plan, summary);
      const candidate: ModelRequest = { ...base, messages: [...fixed, ...messages] };
      // Same meter and calibration for the comparison. Reset only after the replacement commits.
      const after = this.meter.measure(candidate);
      if (after.inputTokens >= measurement.inputTokens || after.inputTokens > policy.triggerTokens) this.fail('Summary did not reduce context below the pressure threshold');
      await this.ctx.commit([{ type: 'context.compacted', payload: jsonData({
        reason: 'token_pressure', messages, summary: response.text, sourceContextRevision: revision,
        summarizedMessageIds: plan.summarizedMessageIds, protectedMessageIds: plan.protectedMessageIds,
        retainedMessageIds: plan.retained.map(message => message.id ?? null), insertionIndex: plan.insertionIndex,
        beforeEstimate: measurement.inputTokens, afterEstimate: after.inputTokens,
        triggerTokens: policy.triggerTokens, targetTokens: policy.targetTokens
      }) }]);
      if (JSON.stringify(this.ctx.messages()) !== JSON.stringify(messages)) throw new SDKError('CONTEXT_PROJECTION_ERROR', 'Commit sink did not apply the context replacement');
      this.meter.reset();
      this.ctx.observe?.({ type: 'context.compaction.completed', beforeTokens: measurement.inputTokens, afterTokens: after.inputTokens });
      return { request: candidate, measurement: this.meter.measure(candidate) };
    } catch (error) {
      if (this.ctx.isStorageFailure() || this.ctx.signal.aborted) throw error;
      if (error instanceof SDKError && ['STORAGE_ERROR', 'ATTEMPT_LIMIT', 'BUDGET_LIMIT', 'BUDGET_UNVERIFIABLE', 'CONTEXT_PROJECTION_ERROR'].includes(error.code)) throw error;
      const blocked = this.ctx.blockingReason?.();
      if (blocked) {
        await this.ctx.commit([{ type: 'context.compaction.failed', payload: { reason: blocked, sourceContextRevision: revision ?? null } }]);
        throw new SDKError(blocked.toUpperCase(), 'Run request budget prevents further context work');
      }
      await this.ctx.commit([{ type: 'context.compaction.failed', payload: {
        reason: error instanceof SDKError ? error.code : 'summary_failed',
        sourceContextRevision: revision ?? null
      } }]);
      if (error instanceof SDKError && error.code === 'CONTEXT_LIMIT') throw error;
      this.fail('Automatic summary failed; original history was preserved');
    }
  }
  observe(usage: UsageRecord | undefined, measurement: ContextMeasurement): void { this.meter.observe(usage, measurement); }
}
