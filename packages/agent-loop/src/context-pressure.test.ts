import { describe, expect, it } from 'vitest';
import {
  applyCompactionPlan, ContextMeter, estimateRequestTokens, planProtectedCompaction, resolveContextPolicy
} from './context-pressure.js';
import { resolveLimits } from './contracts.js';
import type { Message, ModelRequest, UsageRecord } from './contracts.js';
import { imageFromBytes, imageFromUrl } from './images.js';
import { PNG_BYTES } from './testing-images.js';

const request = (messages: Message[], tools: ModelRequest['tools'] = []): ModelRequest => ({ model: 'm', messages, tools, maxOutputTokens: 100 });
const usage = (contextTokens: number): UsageRecord => ({ attemptId: 'a', purpose: 'main', provider: 'test', model: 'm', contextTokens, inputTokens: 1, completeness: 'complete' });

describe('token pressure configuration and planning', () => {
  it('requires a known window and distinguishes disabled auto mode from unknown capacity', () => {
    expect(resolveContextPolicy(undefined, undefined, resolveLimits())).toBeUndefined();
    expect(() => resolveContextPolicy({}, undefined, resolveLimits())).toThrow(/window/i);
    const config = resolveContextPolicy(undefined, 2000, resolveLimits({ maxOutputTokens: 100 }))!;
    expect(config.enabled).toBe(true);
    expect(config.hardInputBudget).toBe(1800);
    expect(resolveContextPolicy(false, 2000, resolveLimits({ maxOutputTokens: 100 }))?.enabled).toBe(false);
    for (const bad of [
      { contextWindowTokens: 100 }, { contextWindowTokens: Infinity },
      { contextWindowTokens: 2000, triggerRatio: 0.5, targetRatio: 0.9 },
      { contextWindowTokens: 2000, keepRecentGroups: 0 },
      { contextWindowTokens: 2000, imageTokens: NaN }
    ]) expect(() => resolveContextPolicy(bad, undefined, resolveLimits({ maxOutputTokens: 100 }))).toThrow();
  });

  it('counts tool schemas, fixed instructions and framing but not base64 characters as text', () => {
    const bytes = new Uint8Array(900_000); bytes.set(PNG_BYTES);
    const small = imageFromBytes(PNG_BYTES), large = imageFromBytes(bytes), remote = imageFromUrl('https://example.com/image.png');
    const estimates = [small, large, remote].map(image => estimateRequestTokens(request([{ role: 'user', content: [image] }]), 400));
    expect(estimates).toEqual([estimates[0], estimates[0], estimates[0]]);
    const base = estimateRequestTokens(request([{ role: 'user', content: 'hello' }]), 400);
    const expanded = estimateRequestTokens(request([
      { role: 'system', content: 'fixed rules '.repeat(50) }, { role: 'user', content: 'hello' }
    ], [{ name: 'x', description: 'schema'.repeat(100), inputSchema: { type: 'object' } }]), 400);
    expect(expanded).toBeGreaterThan(base + 100);
  });

  it('protects current intent and steering while replacing complete older tool groups', () => {
    const messages: Message[] = [
      { id: 'goal', role: 'user', content: 'original goal' },
      { id: 'a', role: 'assistant', content: 'old work', toolCalls: [{ id: 't', name: 'read', arguments: { status: 'valid', value: {} } }] },
      { id: 'result', role: 'tool', content: 'old result', toolCallId: 't' },
      { id: 'steer', role: 'user', content: 'new constraint' },
      { id: 'older', role: 'assistant', content: 'more old work' },
      { id: 'recent', role: 'assistant', content: 'recent work' }
    ];
    const plan = planProtectedCompaction(messages, 1, new Set(['goal', 'steer']))!;
    expect(plan.head.map(m => m.id)).toEqual(['a', 'result', 'older']);
    const projected = applyCompactionPlan(plan, { id: 'summary', role: 'user', content: 'summary' });
    expect(projected.map(m => m.id)).toEqual(['goal', 'summary', 'steer', 'recent']);
    expect(messages).toHaveLength(6);
  });

  it('protects the latest user group when standalone callers provide no message IDs', () => {
    const messages: Message[] = [
      { role: 'user', content: 'goal' }, { role: 'assistant', content: 'old' }, { role: 'assistant', content: 'recent' }
    ];
    expect(planProtectedCompaction(messages, 1)?.head.map(m => m.content)).toEqual(['old']);
  });

  it('calibrates using real contextTokens and resets only after a new context generation', () => {
    const config = resolveContextPolicy({ contextWindowTokens: 2000, estimateTokens: () => 100 }, undefined, resolveLimits({ maxOutputTokens: 100 }))!;
    const meter = new ContextMeter(config);
    const before = meter.measure(request([{ role: 'user', content: 'hello' }]));
    meter.observe(usage(400), before);
    expect(meter.measure(request([])).inputTokens).toBe(400);
    meter.reset();
    expect(meter.measure(request([])).inputTokens).toBe(100);
  });

  it('rejects invalid custom estimator results rather than treating them as zero', () => {
    for (const count of [NaN, Infinity, -1, 0.5]) {
      const config = resolveContextPolicy({ contextWindowTokens: 2000, estimateTokens: () => count }, undefined, resolveLimits({ maxOutputTokens: 100 }))!;
      expect(() => new ContextMeter(config).measure(request([]))).toThrow();
    }
  });
});
