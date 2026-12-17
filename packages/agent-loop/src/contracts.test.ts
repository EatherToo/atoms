import { describe, expect, it } from 'vitest';
import { aggregateUsage, assertJson, resolveLimits, SDKError, validateSchema } from './contracts.js';

describe('portable contracts', () => {
  it('rejects data that cannot be safely persisted or sent across runtimes', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const input of [NaN, Infinity, undefined, 1n, () => {}, cyclic, new Date()]) {
      expect(() => assertJson(input)).toThrow(SDKError);
    }
    expect(() => assertJson(JSON.parse('{"__proto__":{"polluted":true}}'))).toThrow();
    expect(() => assertJson({ a: ['中文', null, 1, true] })).not.toThrow();
  });

  it('validates limits before any run can start', () => {
    for (const value of [-1, NaN, Infinity, 1.5]) {
      expect(() => resolveLimits({ maxModelCalls: value })).toThrow();
    }
    expect(() => resolveLimits({ maxParallelTools: 0 })).toThrow();
    expect(resolveLimits({ maxModelCalls: 0 }).maxModelCalls).toBe(0);
    expect(resolveLimits().maxParallelTools).toBe(1);
  });

  it('validates schemas without mutating arguments or accepting additional properties', () => {
    const schema = { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'], additionalProperties: false };
    expect(validateSchema(schema, { n: 3 })).toEqual({ n: 3 });
    expect(() => validateSchema(schema, { n: '3' })).toThrow();
    expect(() => validateSchema(schema, { n: 3, extra: true })).toThrow();
    expect(() => validateSchema({ $ref: 'https://invalid.example/schema' }, {})).toThrow();
  });

  it('adds every attempt while preserving unknown usage and latest context size', () => {
    const result = aggregateUsage([
      { attemptId: 'a', purpose: 'main', provider: 'p', model: 'm', inputTokens: 100, outputTokens: 10, contextTokens: 100, completeness: 'complete', cost: { usd: 1, source: 'provider' } },
      { attemptId: 'b', purpose: 'main', provider: 'p', model: 'm', inputTokens: 200, outputTokens: 20, contextTokens: 200, completeness: 'complete', cost: { usd: 0.5, source: 'estimate' } },
      { attemptId: 'c', purpose: 'compaction', provider: 'p', model: 'm', completeness: 'unknown' }
    ]);
    expect(result).toMatchObject({ inputTokensKnown: 300, outputTokensKnown: 30, unknownAttempts: 1, knownCostUsd: 1, estimatedCostUsd: 0.5, contextTokens: 200 });
  });
});
