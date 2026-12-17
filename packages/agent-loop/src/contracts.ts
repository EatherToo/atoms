import { Ajv } from 'ajv';
import type { ImagePart, MessageContent, MessagePart } from './content-types.js';
import { MAX_STRUCTURED_PAYLOAD_BYTES } from './payload-limits.js';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonSchema = Record<string, unknown>;
export type Outcome = 'succeeded' | 'failed' | 'partial' | 'denied' | 'cancelled' | 'not_started' | 'unknown';

export class SDKError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable = false,
    public readonly details?: JsonValue
  ) { super(message); this.name = 'SDKError'; }
}

export function assertJson(value: unknown, maxBytes = 1_048_576): asserts value is JsonValue {
  const seen = new Set<object>();
  let nodes = 0;
  const visit = (v: unknown, depth: number): void => {
    if (++nodes > 100_000 || depth > 50) throw new SDKError('INVALID_JSON', 'JSON complexity limit exceeded');
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return;
    if (typeof v === 'number' && Number.isFinite(v)) return;
    if (typeof v !== 'object') throw new SDKError('INVALID_JSON', 'Value is not JSON');
    if (!Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) {
      throw new SDKError('INVALID_JSON', 'Only plain JSON objects are allowed');
    }
    if (seen.has(v)) throw new SDKError('INVALID_JSON', 'Cyclic data');
    seen.add(v);
    for (const [key, child] of Object.entries(v)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new SDKError('INVALID_JSON', 'Unsafe object key');
      visit(child, depth + 1);
    }
    seen.delete(v);
  };
  visit(value, 0);
  if (new TextEncoder().encode(JSON.stringify(value)).length > maxBytes) throw new SDKError('PAYLOAD_LIMIT', 'JSON size limit exceeded');
}

/** Internal data projection: optional fields are omitted, then strictly validated. */
export function jsonData(value: unknown): JsonValue {
  const result: unknown = JSON.parse(JSON.stringify(value));
  assertJson(result, MAX_STRUCTURED_PAYLOAD_BYTES);
  return result;
}

export function validateSchema<T = JsonValue>(schema: JsonSchema, value: unknown): T {
  assertJson(schema, 256 * 1024);
  assertJson(value);
  const checkRefs = (v: unknown): void => {
    if (!v || typeof v !== 'object') return;
    for (const [k, item] of Object.entries(v)) {
      if (k === '$ref' && typeof item === 'string' && !item.startsWith('#')) throw new SDKError('INVALID_SCHEMA', 'Remote schema references are disabled');
      checkRefs(item);
    }
  };
  checkRefs(schema);
  try {
    const validate = new Ajv({ strict: false, allErrors: true, validateFormats: false }).compile(schema);
    if (!validate(value)) throw new SDKError('INVALID_ARGUMENTS', JSON.stringify(validate.errors));
    return structuredClone(value) as T;
  } catch (error) {
    if (error instanceof SDKError) throw error;
    throw new SDKError('INVALID_SCHEMA', error instanceof Error ? error.message : String(error));
  }
}

export interface Limits {
  maxModelCalls: number;
  maxAttemptsPerStep: number;
  maxTotalAttempts: number;
  maxAuxiliaryCalls: number;
  maxToolCalls: number;
  maxParallelTools: number;
  maxRunDurationMs: number;
  modelRequestTimeoutMs: number;
  toolTimeoutMs: number;
  maxCostUsd: number;
  maxOutputTokens: number;
}
export function resolveLimits(input: Partial<Limits> = {}): Readonly<Limits> {
  const defaults: Limits = {
    maxModelCalls: 12, maxAttemptsPerStep: 3, maxTotalAttempts: 24, maxAuxiliaryCalls: 2, maxToolCalls: 40,
    maxParallelTools: 1, maxRunDurationMs: 180_000, modelRequestTimeoutMs: 90_000,
    toolTimeoutMs: 10_000, maxCostUsd: Number.MAX_VALUE, maxOutputTokens: 4096
  };
  for (const [key, value] of Object.entries(input)) {
    if (!(key in defaults) || typeof value !== 'number' || !Number.isFinite(value) || value < 0 ||
      (key !== 'maxCostUsd' && !Number.isSafeInteger(value)) ||
      (['maxAttemptsPerStep', 'maxParallelTools', 'maxOutputTokens'].includes(key) && value === 0)) {
      throw new SDKError('INVALID_LIMIT', `Invalid limit: ${key}`);
    }
  }
  return Object.freeze({ ...defaults, ...input });
}

export interface UsageRecord {
  attemptId: string;
  purpose: 'main' | 'compaction' | 'auxiliary';
  provider: string;
  model: string;
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  cacheReadTokens?: number | undefined;
  cacheWriteTokens?: number | undefined;
  reasoningTokens?: number | undefined;
  contextTokens?: number | undefined;
  completeness: 'complete' | 'partial' | 'unknown';
  cost?: { usd: number; source: 'provider' | 'estimate' } | undefined;
}
export interface UsageSummary {
  attempts: number; inputTokensKnown: number; outputTokensKnown: number;
  unknownAttempts: number; knownCostUsd: number; estimatedCostUsd: number;
  contextTokens?: number | undefined;
}
export function aggregateUsage(records: readonly UsageRecord[]): UsageSummary {
  const result: UsageSummary = { attempts: records.length, inputTokensKnown: 0, outputTokensKnown: 0, unknownAttempts: 0, knownCostUsd: 0, estimatedCostUsd: 0 };
  for (const record of records) {
    result.inputTokensKnown += record.inputTokens ?? 0;
    result.outputTokensKnown += record.outputTokens ?? 0;
    if (record.completeness !== 'complete') result.unknownAttempts++;
    if (record.contextTokens !== undefined) result.contextTokens = record.contextTokens;
    if (record.cost) result[record.cost.source === 'provider' ? 'knownCostUsd' : 'estimatedCostUsd'] += record.cost.usd;
  }
  return result;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: { status: 'valid'; value: JsonValue } | { status: 'invalid'; raw: string; error: string };
}
export interface Message {
  id?: string | undefined;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: MessageContent;
  toolCalls?: ToolCall[] | undefined;
  toolCallId?: string | undefined;
  name?: string | undefined;
  native?: JsonValue | undefined;
}
export interface ModelRequest {
  model: string; messages: readonly Message[]; tools: readonly ToolDeclaration[]; maxOutputTokens: number;
  purpose?: 'main' | 'compaction' | 'auxiliary';
}
export interface ToolDeclaration { name: string; description: string; inputSchema: JsonSchema }
export type ModelEvent =
  | {type:'reasoning.summary';id:string;delta:string}
  | { type: 'text'; delta: string }
  | { type: 'tool.start'; id: string; name: string }
  | { type: 'tool.delta'; id: string; delta: string }
  | { type: 'usage'; usage: Partial<Omit<UsageRecord, 'attemptId' | 'purpose' | 'provider' | 'model' | 'completeness'>>; mode?: 'delta' | 'cumulative' }
  | { type: 'native'; value: JsonValue }
  | { type: 'finish'; reason: 'stop' | 'tool_calls' | 'length' | 'content_filter' }
  | { type: 'error'; error: Error };
export interface ModelAdapter {
  id: string;
  /** Explicit false rejects vision inputs locally. Unspecified custom adapters receive the original parts. */
  supportsImages?: boolean | undefined;
  contextWindowTokens?: number | undefined;
  stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent>;
}
export interface ToolResult {
  outcome: Outcome;
  content: string;
  images?: readonly ImagePart[] | undefined;
  data?: JsonValue | undefined;
  invocationId?: string | undefined;
  effectReceipt?: JsonValue | undefined;
  cleanup?: 'complete' | 'incomplete' | undefined;
}
export interface ToolContext {
  invocationId: string; runId: string; signal: AbortSignal; emitProgress(value: JsonValue): void;
}
export interface AgentTool<Input = JsonValue> extends ToolDeclaration {
  execution: 'parallel' | 'exclusive';
  effect: 'read' | 'write' | 'external';
  timeoutMs?: number | undefined;
  cancellation?: 'managed' | undefined;
  prepare?: ((value: JsonValue) => Promise<JsonValue> | JsonValue) | undefined;
  assertBinding?: (() => Promise<void>) | undefined;
  execute(input: Input, context: ToolContext): Promise<ToolResult>;
}
export type CancelInputResult =
  | { outcome: "withdrawn"; queueId: string }
  | { outcome: "already-started"; runId: string }
  | { outcome: "not-found" };
export type UserInput = (
  | { text: string; images?: readonly ImagePart[]; content?: never }
  | { images: readonly ImagePart[]; text?: string; content?: never }
  | { content: readonly MessagePart[]; text?: never; images?: never }
) & { clientRequestId?: string | undefined };
export interface RunResult {
  runId: string;
  status: 'completed' | 'stopped' | 'cancelled' | 'failed' | 'interrupted';
  reason: string;
  usage: UsageSummary;
  unresolvedInvocations: string[];
  durability: 'committed' | 'uncertain';
  cleanup: 'complete' | 'incomplete';
  error?: string | undefined;
}
export type Observation = { type: string; [key: string]: unknown };
export function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
export function newId(): string { return crypto.randomUUID(); }
