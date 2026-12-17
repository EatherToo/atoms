import { assertJson, errorMessage, newId, SDKError } from './contracts.js';
import type { ModelAdapter, ModelEvent, ModelRequest, ToolCall, UsageRecord, Observation, JsonValue } from './contracts.js';
import { raceSignal, sleep } from './lifecycle.js';
import { validateImageMessages } from './images.js';

export interface ModelResponse {
  text: string; toolCalls: ToolCall[];
  finish: 'stop' | 'tool_calls' | 'length' | 'content_filter';
  usage: Partial<UsageRecord>;
  native?: JsonValue | undefined;
}
export class ResponseAccumulator {
  private text = '';
  private calls = new Map<string, { name: string; raw: string }>();
  private usage: Partial<UsageRecord> = {};
  private reason?: ModelResponse['finish'];
  private native?: JsonValue;
  private hasSummary=false;
  get hasOutput(): boolean { return this.text.length > 0 || this.calls.size > 0 || this.hasSummary; }
  get partialUsage(): Partial<UsageRecord> { return { ...this.usage }; }
  apply(event: ModelEvent): void {
    if (event.type === 'error') throw event.error;
    if (this.reason && event.type !== 'usage' && event.type !== 'native') throw new SDKError('INVALID_STREAM', 'Output after response finish');
    switch (event.type) {
      case 'reasoning.summary': this.hasSummary ||= Boolean(event.delta); break;
      case 'text':
        this.text += event.delta;
        if (this.text.length > 1_048_576) throw new SDKError('OUTPUT_LIMIT', 'Model output too large');
        break;
      case 'tool.start':
        if (this.calls.has(event.id)) throw new SDKError('INVALID_STREAM', 'Duplicate tool call ID');
        if (this.calls.size >= 100) throw new SDKError('OUTPUT_LIMIT', 'Too many tool calls');
        this.calls.set(event.id, { name: event.name, raw: '' });
        break;
      case 'tool.delta': {
        const call = this.calls.get(event.id);
        if (!call) throw new SDKError('INVALID_STREAM', 'Arguments without tool start');
        call.raw += event.delta;
        if (call.raw.length > 262_144) throw new SDKError('OUTPUT_LIMIT', 'Tool arguments too large');
        break;
      }
      case 'usage':
        for (const [key, value] of Object.entries(event.usage)) {
          if (typeof value === 'number') {
            if (!Number.isFinite(value) || value < 0) throw new SDKError('INVALID_USAGE', 'Invalid provider usage');
            const k = key as keyof UsageRecord;
            const old = this.usage[k];
            Object.assign(this.usage, { [key]: event.mode === 'delta' && typeof old === 'number' ? old + value : value });
          } else if (value !== undefined) Object.assign(this.usage, { [key]: value });
        }
        break;
      case 'native': assertJson(event.value); this.native = event.value; break;
      case 'finish': this.reason = event.reason; break;
    }
  }
  finish(): ModelResponse {
    if (!this.reason) throw new SDKError('INCOMPLETE_STREAM', 'Stream ended without a finish event', true);
    const toolCalls: ToolCall[] = [...this.calls].map(([id, call]) => {
      try {
        const value: unknown = JSON.parse(call.raw || '{}');
        assertJson(value, 262_144);
        return { id, name: call.name, arguments: { status: 'valid', value } };
      } catch (error) {
        return { id, name: call.name, arguments: { status: 'invalid', raw: call.raw, error: errorMessage(error) } };
      }
    });
    return { text: this.text, toolCalls, finish: this.reason, usage: { ...this.usage }, native: this.native };
  }
}

export async function* parseSSE(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', event = 'message';
  let data: string[] = [];
  const processLine = (line: string): { event: string; data: string } | undefined => {
    if (!line) {
      const result = data.length ? { event, data: data.join('\n') } : undefined;
      data = []; event = 'message'; return result;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') event = value;
    if (field === 'data') data.push(value);
    if (data.reduce((n, s) => n + s.length, 0) > 5_242_880) throw new SDKError('SSE_LIMIT', 'SSE event too large');
  };
  try {
    while (true) {
      const next = reader.read();
      const { value, done } = signal ? await raceSignal(next, signal) : await next;
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (buffer.length > 5_242_880) throw new SDKError('SSE_LIMIT', 'SSE buffer too large');
      if (done) buffer += '\n\n';
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        const parsed = processLine(line);
        if (parsed) yield parsed;
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export interface AttemptSettlement { attemptId: string; status: 'succeeded' | 'failed'; usage: UsageRecord; error?: string | undefined }
export interface ModelStepOptions {
  signal: AbortSignal;
  maxAttempts?: number;
  allowPartialRetry?: boolean;
  retryDelayMs?: number;
  onAttemptStart?: ((attemptId: string) => Promise<void>) | undefined;
  onAttempt?: ((attempt: AttemptSettlement) => Promise<void>) | undefined;
  onObservation?: ((event: Observation) => void) | undefined;
  estimateCost?: ((usage: UsageRecord) => number | undefined) | undefined;
}
export async function runModelStep(model: ModelAdapter, request: ModelRequest, options: ModelStepOptions): Promise<{ response: ModelResponse; usage: UsageRecord[] }> {
  validateImageMessages(request.messages, model.supportsImages);
  const usage: UsageRecord[] = [];
  const max = options.maxAttempts ?? 3;
  for (let n = 0; n < max; n++) {
    options.signal.throwIfAborted();
    const attemptId = newId();
    await options.onAttemptStart?.(attemptId);
    const accumulator = new ResponseAccumulator();
    let response: ModelResponse | undefined;
    let failure: unknown;
    const iterator = model.stream(structuredClone(request), options.signal)[Symbol.asyncIterator]();
    try {
      while (true) {
        const item = await raceSignal(iterator.next(), options.signal);
        if (item.done) break;
        accumulator.apply(item.value);
        options.onObservation?.({ type: 'model.delta', attemptId, event: item.value });
      }
      response = accumulator.finish();
    } catch (error) { failure = error; }
    finally { if (iterator.return) void iterator.return().catch(() => {}); }
    const partial = accumulator.partialUsage;
    const record: UsageRecord = {
      ...partial, attemptId, purpose: request.purpose ?? 'main', provider: model.id, model: request.model,
      completeness: response && partial.inputTokens !== undefined && partial.outputTokens !== undefined ? 'complete'
        : Object.keys(partial).length ? 'partial' : 'unknown'
    };
    let pricingFailure: unknown;
    if (!record.cost && options.estimateCost) {
      try {
        const estimate = options.estimateCost(structuredClone(record));
        if (estimate !== undefined) {
          if (!Number.isFinite(estimate) || estimate < 0) throw new SDKError('INVALID_COST', 'Cost estimator returned an invalid amount');
          record.cost = { usd: estimate, source: 'estimate' };
        }
      } catch (error) { pricingFailure = error; }
    }
    usage.push(record);
    // Persistence is deliberately outside the provider catch: a failed commit must never retry a request.
    await options.onAttempt?.({ attemptId, status: response ? 'succeeded' : 'failed', usage: record, error: failure ? errorMessage(failure) : undefined });
    if (pricingFailure) throw pricingFailure;
    if (response) return { response, usage };
    const retryable = failure instanceof SDKError ? failure.retryable : Boolean((failure as { retryable?: boolean } | undefined)?.retryable);
    if (options.signal.aborted || !retryable || n + 1 >= max || (accumulator.hasOutput && !options.allowPartialRetry)) throw failure;
    const delay = options.retryDelayMs ?? Math.min(10_000, 500 * 2 ** n);
    options.onObservation?.({ type: 'retry.scheduled', attemptId, delayMs: delay });
    await sleep(delay, options.signal);
  }
  throw new SDKError('ATTEMPT_LIMIT', 'No model attempts permitted');
}
