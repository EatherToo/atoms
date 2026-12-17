import { describe, expect, it } from 'vitest';
import { runCommand } from './process.js';

describe('owned Node processes', () => {
  it('uses argv rather than shell interpolation and captures bounded output', async () => {
    const result = await runCommand({ command: process.execPath, args: ['-e', 'console.log(process.argv[1])', '$(echo unsafe)'], timeoutMs: 1000 });
    expect(result.stdout.trim()).toBe('$(echo unsafe)');
    expect(result.exitCode).toBe(0);
  });

  it('terminates a cancelled process before resolving', async () => {
    const controller = new AbortController();
    const run = runCommand({ command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], signal: controller.signal, timeoutMs: 5000 });
    controller.abort();
    const result = await run;
    expect(result.cancelled).toBe(true);
    expect(() => process.kill(result.pid!, 0)).toThrow();
  });

  it('kills output-flooding processes and marks output as truncated', async () => {
    const result = await runCommand({ command: process.execPath, args: ['-e', 'process.stdout.write("x".repeat(100000));setInterval(()=>{},1000)'], maxOutputBytes: 1000, timeoutMs: 1000 });
    expect(result.stdout.length).toBeLessThanOrEqual(1000);
    expect(result.truncated).toBe(true);
  });
});
