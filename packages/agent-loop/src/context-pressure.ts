import { SDKError } from './contracts.js';
import type { Limits, Message, ModelRequest, UsageRecord } from './contracts.js';
import { contentParts } from './images.js';
import { groupMessages } from './context.js';

export type TokenEstimator = (request: ModelRequest) => number;
export interface AutoContextOptions {
  enabled?: boolean;
  contextWindowTokens?: number;
  safetyMarginTokens?: number;
  triggerRatio?: number;
  targetRatio?: number;
  keepRecentGroups?: number;
  summaryMaxOutputTokens?: number;
  maxCompactionsPerRun?: number;
  imageTokens?: number;
  estimateTokens?: TokenEstimator;
}
export interface ResolvedContextPolicy {
  enabled: boolean;
  contextWindowTokens: number;
  safetyMarginTokens: number;
  hardInputBudget: number;
  triggerTokens: number;
  targetTokens: number;
  keepRecentGroups: number;
  summaryMaxOutputTokens: number;
  maxCompactionsPerRun: number;
  imageTokens: number;
  estimateTokens?: TokenEstimator;
}
function integer(value: number, label: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || value < minimum) throw new SDKError('INVALID_CONTEXT_CONFIG', `Invalid ${label}`);
  return value;
}
export function resolveContextPolicy(options: AutoContextOptions | false | undefined, modelWindow: number | undefined, limits: Readonly<Limits>): ResolvedContextPolicy | undefined {
  const input = options === false ? {} : options ?? {};
  if (options !== undefined && options !== false && (!options || typeof options !== 'object' || Array.isArray(options))) throw new SDKError('INVALID_CONTEXT_CONFIG', 'Invalid context policy');
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new SDKError('INVALID_CONTEXT_CONFIG', 'Invalid context enabled flag');
  const window = input.contextWindowTokens ?? modelWindow;
  if (window === undefined) {
    if (options && options.enabled !== false) throw new SDKError('CONTEXT_WINDOW_REQUIRED', 'Automatic compaction requires a known model context window');
    return;
  }
  integer(window, 'context window', 1);
  const safety = integer(input.safetyMarginTokens ?? Math.min(1024, Math.ceil(window * 0.05)), 'safety margin');
  const hardInputBudget = window - limits.maxOutputTokens - safety;
  if (hardInputBudget <= 0) throw new SDKError('INVALID_CONTEXT_CONFIG', 'Model window must exceed output reserve and safety margin');
  const trigger = input.triggerRatio ?? 0.85, target = input.targetRatio ?? 0.60;
  if (!Number.isFinite(trigger) || !Number.isFinite(target) || target <= 0 || trigger > 1 || target >= trigger) throw new SDKError('INVALID_CONTEXT_CONFIG', 'Require 0 < targetRatio < triggerRatio <= 1');
  const summaryMaxOutputTokens = integer(input.summaryMaxOutputTokens ?? Math.min(1024, limits.maxOutputTokens), 'summary output tokens', 1);
  if (summaryMaxOutputTokens + safety >= window) throw new SDKError('INVALID_CONTEXT_CONFIG', 'Summary reserve leaves no input context');
  if (input.estimateTokens !== undefined && typeof input.estimateTokens !== 'function') throw new SDKError('INVALID_CONTEXT_CONFIG', 'Invalid token estimator');
  return Object.freeze({
    enabled: options !== false && input.enabled !== false,
    contextWindowTokens: window, safetyMarginTokens: safety, hardInputBudget,
    triggerTokens: Math.floor(hardInputBudget * trigger), targetTokens: Math.floor(hardInputBudget * target),
    keepRecentGroups: integer(input.keepRecentGroups ?? 4, 'recent groups', 1),
    summaryMaxOutputTokens,
    maxCompactionsPerRun: integer(input.maxCompactionsPerRun ?? 2, 'compaction count'),
    imageTokens: integer(input.imageTokens ?? 8192, 'image token estimate', 1),
    ...(input.estimateTokens ? { estimateTokens: input.estimateTokens } : {})
  });
}

/** Conservative portable fallback. Image payload bytes are intentionally excluded. */
export function estimateRequestTokens(request: ModelRequest, imageTokens = 8192): number {
  const bytes = (value: string) => new TextEncoder().encode(value).length;
  let textBytes = 0, images = 0;
  for (const message of request.messages) {
    for (const part of contentParts(message.content)) {
      if (part.type === 'text') textBytes += bytes(part.text);
      else images++;
    }
    if (message.toolCalls?.length) textBytes += bytes(JSON.stringify(message.toolCalls));
    if (message.native !== undefined) textBytes += bytes(JSON.stringify(message.native));
    if (message.name) textBytes += bytes(message.name);
    if (message.toolCallId) textBytes += bytes(message.toolCallId);
  }
  if (request.tools.length) textBytes += bytes(JSON.stringify(request.tools));
  return 16 + request.messages.length * 8 + request.tools.length * 8 + Math.ceil(textBytes / 3) + images * imageTokens;
}
export interface ContextMeasurement {
  inputTokens: number;
  rawInputTokens: number;
  source: 'heuristic' | 'custom' | 'provider-adjusted';
}
export class ContextMeter {
  private scale = 1;
  private offset = 0;
  constructor(readonly policy: ResolvedContextPolicy) {}
  measure(request: ModelRequest): ContextMeasurement {
    const rawInputTokens = this.policy.estimateTokens
      ? this.policy.estimateTokens(structuredClone(request))
      : estimateRequestTokens(request, this.policy.imageTokens);
    integer(rawInputTokens, 'token estimate');
    const inputTokens = Math.ceil(rawInputTokens * this.scale + this.offset);
    integer(inputTokens, 'adjusted token estimate');
    return { rawInputTokens, inputTokens, source: this.scale !== 1 || this.offset ? 'provider-adjusted' : this.policy.estimateTokens ? 'custom' : 'heuristic' };
  }
  observe(usage: UsageRecord | undefined, estimate: ContextMeasurement): void {
    if (usage?.contextTokens === undefined) return;
    const actual = integer(usage.contextTokens, 'provider context tokens');
    if (estimate.rawInputTokens > 0) this.scale = Math.max(this.scale, actual / estimate.rawInputTokens);
    else this.offset = Math.max(this.offset, actual);
  }
  reset(): void { this.scale = 1; this.offset = 0; }
}

export interface ProtectedCompactionPlan {
  head: Message[];
  retained: Message[];
  insertionIndex: number;
  summarizedMessageIds: Array<string | null>;
  protectedMessageIds: string[];
}
export function planProtectedCompaction(messages: readonly Message[], keepRecentGroups: number, protectedMessageIds: ReadonlySet<string> = new Set()): ProtectedCompactionPlan | undefined {
  integer(keepRecentGroups, 'recent groups', 1);
  const groups = groupMessages(messages);
  const latestUser = protectedMessageIds.size ? undefined : [...messages].reverse().find(message => message.role === 'user');
  const keep = new Set<number>();
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]!;
    if (i >= groups.length - keepRecentGroups || group.some(message => message.role === 'system' || message === latestUser || (message.id && protectedMessageIds.has(message.id)))) keep.add(i);
  }
  const removed = groups.map((_group, i) => i).filter(i => !keep.has(i));
  if (!removed.length) return;
  const first = removed[0]!;
  const head = groups.filter((_group, i) => !keep.has(i)).flat();
  const retained = groups.filter((_group, i) => keep.has(i)).flat();
  const insertionIndex = groups.filter((_group, i) => keep.has(i) && i < first).flat().length;
  return {
    head, retained, insertionIndex,
    summarizedMessageIds: head.map(message => message.id ?? null),
    protectedMessageIds: retained.flatMap(message => message.id && protectedMessageIds.has(message.id) ? [message.id] : [])
  };
}
export function applyCompactionPlan(plan: ProtectedCompactionPlan, summary: Message): Message[] {
  return [...plan.retained.slice(0, plan.insertionIndex), summary, ...plan.retained.slice(plan.insertionIndex)];
}
