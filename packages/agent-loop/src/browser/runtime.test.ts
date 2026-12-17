import { describe, expect, it } from 'vitest';
import { compileBrowserScript, createSandboxRuntime } from './runtime.js';

describe('browser runtime boundary', () => {
  it('parses exports structurally and rejects unsupported imports before isolation', () => {
    expect(compileBrowserScript('export function run(args){ return args; }')).toContain('function run');
    expect(compileBrowserScript('export default async args => args')).toContain('return');
    expect(() => compileBrowserScript('import x from "./x.js"; export function run(){}')).toThrow(/import/i);
    expect(() => compileBrowserScript('export async function run(){ await import("https://example.com/x.js") }')).toThrow(/import/i);
    expect(() => compileBrowserScript('export const value = 1')).toThrow(/export.*run|entry/i);
  });
  it('does not silently execute browser scripts on a Node host without DOM isolation', async () => {
    const runtime = createSandboxRuntime();
    await expect(runtime.runScript({ entry: 'scripts/a.js', files: { 'scripts/a.js': 'export function run(){return 1}' }, args: [], invocationId: 'i' }, {
      signal: new AbortController().signal, invocationId: 'i', runId: 'r', emitProgress() {}
    })).rejects.toThrow(/browser|DOM/i);
  });
});
