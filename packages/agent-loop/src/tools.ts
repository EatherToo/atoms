import { assertJson, errorMessage, jsonData, SDKError, validateSchema } from './contracts.js';
import type { AgentTool, JsonValue, ToolCall, ToolResult } from './contracts.js';
import type { PendingEvent } from './journal.js';
import { raceSignal, timedSignal } from './lifecycle.js';
import { IMAGE_LIMITS, normalizeImageArray } from './images.js';

export interface ToolExecutionOptions {
  signal: AbortSignal;
  runId?: string;
  maxParallel?: number;
  timeoutMs?: number;
  truncated?: boolean;
  maxCalls?: number;
  prepare?: (tool: AgentTool, input: JsonValue) => Promise<JsonValue>;
  authorize?: (tool: AgentTool, input: JsonValue, invocationId: string, signal: AbortSignal) => Promise<boolean>;
  commit?: ((event: PendingEvent) => Promise<void>) | undefined;
  onProgress?: ((invocationId: string, value: JsonValue) => void) | undefined;
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}
function checkedResult(result: ToolResult): ToolResult {
  const raw: unknown = result;
  assertJson(raw, result.images !== undefined ? IMAGE_LIMITS.maxMessageBytes : 1_048_576);
  if (typeof result.content !== 'string' || !['succeeded', 'failed', 'partial', 'denied', 'cancelled', 'not_started', 'unknown'].includes(result.outcome)) {
    throw new SDKError('INVALID_TOOL_RESULT', 'Invalid tool result');
  }
  return result.images !== undefined ? { ...result, images: normalizeImageArray(result.images) } : result;
}
export function defineTool<T = JsonValue>(tool: AgentTool<T>): AgentTool<T> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name)) throw new SDKError('INVALID_TOOL', 'Invalid model tool name');
  assertJson(tool.inputSchema);
  return Object.freeze({ ...tool, inputSchema: freeze(structuredClone(tool.inputSchema)) });
}

export async function executeTools(calls: readonly ToolCall[], tools: readonly AgentTool[], options: ToolExecutionOptions): Promise<ToolResult[]> {
  const registry = new Map<string, AgentTool>();
  for (const tool of tools) {
    if (registry.has(tool.name)) throw new SDKError('DUPLICATE_TOOL', `Duplicate tool ${tool.name}`);
    registry.set(tool.name, tool);
  }
  if (new Set(calls.map(c => c.id)).size !== calls.length) throw new SDKError('DUPLICATE_CALL', 'Duplicate invocation ID');
  const max = options.maxParallel ?? 1;
  if (!Number.isSafeInteger(max) || max < 1) throw new SDKError('INVALID_LIMIT', 'Invalid tool concurrency');
  const results: ToolResult[] = new Array(calls.length);
  const group = new AbortController();
  const signal = AbortSignal.any([options.signal, group.signal]);
  const settle = async (call: ToolCall, result: ToolResult): Promise<ToolResult> => {
    const value = { ...result, content: result.content.slice(0, 32_000), invocationId: call.id };
    await options.commit?.({ type: 'tool.settled', runId: options.runId, payload: jsonData(value) });
    return value;
  };
  const one = async (call: ToolCall, index: number): Promise<ToolResult> => {
    const tool = registry.get(call.name);
    if (options.truncated || index >= (options.maxCalls ?? Infinity) || signal.aborted) return settle(call, { outcome: 'not_started', content: 'Tool was not dispatched: cancelled, truncated or tool budget reached.' });
    if (!tool) return settle(call, { outcome: 'failed', content: `Unknown tool: ${call.name}` });
    if (call.arguments.status === 'invalid') return settle(call, { outcome: 'failed', content: `Invalid JSON arguments: ${call.arguments.error}` });
    let input: JsonValue;
    try {
      input = validateSchema(tool.inputSchema, call.arguments.value);
      if (tool.prepare) input = await tool.prepare(input);
      if (options.prepare) input = await options.prepare(tool, input);
      input = freeze(validateSchema(tool.inputSchema, input));
      if (options.authorize && !await raceSignal(options.authorize(tool, input, call.id, signal), signal)) {
        return settle(call, { outcome: 'denied', content: 'Tool permission denied' });
      }
      await tool.assertBinding?.();
    } catch (error) {
      const stale = (error as { code?: string } | undefined)?.code === 'MCP_STALE_BINDING';
      return settle(call, { outcome: signal.aborted || stale ? 'not_started' : 'failed', content: errorMessage(error) });
    }
    if (signal.aborted) return settle(call, { outcome: 'not_started', content: 'Cancelled before dispatch' });
    await options.commit?.({
      type: 'tool.started', runId: options.runId,
      payload: jsonData({ invocationId: call.id, name: tool.name, input, effect: tool.effect })
    });
    const timeout = timedSignal(signal, tool.timeoutMs ?? options.timeoutMs ?? 10_000);
    let acceptingProgress = true;
    let result: ToolResult;
    let execution: Promise<ToolResult> | undefined;
    try {
      execution = Promise.resolve().then(() => {
        timeout.signal.throwIfAborted();
        return tool.execute(input, {
          invocationId: call.id, runId: options.runId ?? '', signal: timeout.signal,
          emitProgress(value) {
            if (!acceptingProgress || timeout.signal.aborted) return;
            try { assertJson(value, 2000); options.onProgress?.(call.id, value); } catch { /* Observers cannot change execution facts. */ }
          }
        });
      });
      result = await raceSignal(execution, timeout.signal);
      result = checkedResult(result);
    } catch (error) {
      result = {
        outcome: timeout.signal.aborted ? (tool.effect === 'read' ? 'cancelled' : 'unknown')
          : tool.effect === 'read' ? 'failed' : 'unknown',
        content: errorMessage(error),
        ...(timeout.signal.aborted ? { cleanup: 'incomplete' as const } : {})
      };
      if (timeout.signal.aborted && tool.cancellation === 'managed' && execution) {
        const grace = timedSignal(new AbortController().signal, 2500);
        try {
          const settled = await raceSignal(execution, grace.signal);
          result = checkedResult(settled);
        } catch { /* Unknown outcome remains explicit when managed cleanup fails. */ }
        finally { grace.dispose(); }
      }
    } finally { acceptingProgress = false; timeout.dispose(); }
    return settle(call, result);
  };
  let index = 0;
  while (index < calls.length) {
    const first = calls[index]!;
    if (registry.get(first.name)?.execution !== 'parallel' || max === 1 || options.prepare) {
      results[index] = await one(first, index); index++; continue;
    }
    const start = index;
    while (index < calls.length && registry.get(calls[index]!.name)?.execution === 'parallel') index++;
    const end = index;
    let next = start;
    let failure: unknown;
    await Promise.all(Array.from({ length: Math.min(max, end - start) }, async () => {
      while (next < end && failure === undefined) {
        const current = next++;
        try { results[current] = await one(calls[current]!, current); }
        catch (error) { failure = error; group.abort(error); }
      }
    }));
    if (failure !== undefined) throw failure;
  }
  return results;
}
