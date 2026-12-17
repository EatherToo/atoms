import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { SDKError } from '../contracts.js';
import type { SkillScriptExecutor } from '../skills.js';

export interface CommandRequest {
  command: string; args?: readonly string[]; cwd?: string; env?: Record<string, string>;
  signal?: AbortSignal; timeoutMs?: number; maxOutputBytes?: number; shell?: boolean;
  onOutput?: (text: string) => void;
}
export interface CommandResult {
  pid?: number | undefined; stdout: string; stderr: string; exitCode: number | null;
  cancelled: boolean; timedOut: boolean; truncated: boolean; cleanup: 'complete' | 'incomplete';
}
export function safeEnvironment(explicit: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR', 'TEMP', 'SystemRoot', 'PATHEXT', 'COMSPEC']) if (process.env[key] !== undefined) env[key] = process.env[key]!;
  return { ...env, ...explicit };
}
export async function terminateOwnedProcessTree(pid: number, signal: NodeJS.Signals = 'SIGTERM', detached = false): Promise<void> {
  if (process.platform === 'win32') {
    await promisify(execFile)('taskkill', ['/PID', String(pid), '/T', ...(signal === 'SIGKILL' ? ['/F'] : [])], { timeout: 2000 }).catch(() => {});
    return;
  }
  if (!detached) {
    const output = await promisify(execFile)('ps', ['-A', '-o', 'pid=,ppid='], { timeout: 1000, maxBuffer: 1_048_576 }).catch(() => ({ stdout: '' }));
    const rows = String(output.stdout).trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
    const children = new Set<number>([pid]);
    let added = true;
    while (added) {
      added = false;
      for (const [child, parent] of rows) if (child && parent && children.has(parent) && !children.has(child)) { children.add(child); added = true; }
    }
    for (const child of [...children].reverse()) { try { process.kill(child, signal); } catch { /* already exited */ } }
  } else {
    try { process.kill(-pid, signal); } catch { try { process.kill(pid, signal); } catch { /* already exited */ } }
  }
}
export async function runCommand(request: CommandRequest): Promise<CommandResult> {
  const max = request.maxOutputBytes ?? 1_048_576;
  const timeoutMs = request.timeoutMs ?? 30_000;
  if (!request.command || !Number.isSafeInteger(max) || max < 1 || !Number.isFinite(timeoutMs) || timeoutMs < 0) throw new SDKError('INVALID_COMMAND', 'Invalid process limits');
  if (request.signal?.aborted) return { stdout: '', stderr: '', exitCode: null, cancelled: true, timedOut: false, truncated: false, cleanup: 'complete' };
  return new Promise((resolve, reject) => {
    const detached = process.platform !== 'win32';
    const child = spawn(request.command, [...(request.args ?? [])], {
      ...(request.cwd ? { cwd: request.cwd } : {}),
      env: safeEnvironment(request.env), shell: request.shell ?? false, detached,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let bytes = 0, cancelled = false, timedOut = false, truncated = false, done = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined, hardTimer: ReturnType<typeof setTimeout> | undefined;
    let exitCode: number | null = null;
    const finish = (cleanup: CommandResult['cleanup']) => {
      if (done) return;
      done = true;
      clearTimeout(timeout); clearTimeout(killTimer); clearTimeout(hardTimer);
      request.signal?.removeEventListener('abort', abort);
      resolve({ pid: child.pid, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), exitCode, cancelled, timedOut, truncated, cleanup });
    };
    const stop = () => {
      if (killTimer || done) return;
      if (child.pid) void terminateOwnedProcessTree(child.pid, 'SIGTERM', detached);
      killTimer = setTimeout(() => { if (child.pid) void terminateOwnedProcessTree(child.pid, 'SIGKILL', detached); }, 100);
      hardTimer = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); finish('incomplete'); }, 1500);
    };
    const abort = () => { cancelled = true; stop(); };
    const timeout = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    request.signal?.addEventListener('abort', abort, { once: true });
    if (request.signal?.aborted) abort();
    const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
      const available = Math.max(0, max - bytes);
      if (available) {
        const part = chunk.subarray(0, available);
        chunks.push(part); bytes += part.length;
        try { request.onOutput?.(part.toString('utf8').slice(0, 2000)); } catch { /* observers do not control execution */ }
      }
      if (chunk.length > available) { truncated = true; stop(); }
    };
    child.stdout.on('data', collect(stdout)); child.stderr.on('data', collect(stderr));
    child.once('error', error => {
      clearTimeout(timeout); clearTimeout(killTimer); clearTimeout(hardTimer);
      request.signal?.removeEventListener('abort', abort);
      if (!done) { done = true; reject(new SDKError('PROCESS_START_FAILED', error.message)); }
    });
    child.once('exit', code => { exitCode = code; });
    child.once('close', () => finish('complete'));
  });
}

/** Trusted Node execution. This is process management, not an OS security sandbox. */
export function createNodeSkillExecutor(options: { mode: 'disabled' | 'trusted-host'; cwd: string }): SkillScriptExecutor {
  return {
    async execute(snapshot, scriptPath, args, ctx) {
      if (options.mode !== 'trusted-host') throw new SDKError('SKILL_SCRIPT_UNSUPPORTED', 'Node script execution is disabled');
      if (!/\.(?:mjs|js|cjs)$/.test(scriptPath)) throw new SDKError('SKILL_SCRIPT_UNSUPPORTED', 'Only Node JavaScript scripts are enabled');
      const directory = await mkdtemp(join(tmpdir(), 'flash-skill-'));
      try {
        for (const [path, content] of Object.entries(snapshot.files)) {
          const target = join(directory, path);
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, content, { flag: 'wx', mode: 0o400 });
        }
        const result = await runCommand({
          command: process.execPath, args: [join(directory, scriptPath), ...args],
          cwd: options.cwd, signal: ctx.signal, timeoutMs: 30_000,
          onOutput: text => ctx.emitProgress(text)
        });
        return {
          outcome: result.cleanup === 'incomplete' || result.cancelled || result.timedOut ? 'unknown' : result.exitCode === 0 ? 'succeeded' : 'failed',
          content: result.stdout + (result.stderr ? `\n${result.stderr}` : ''), cleanup: result.cleanup
        };
      } finally { await rm(directory, { recursive: true, force: true }); }
    }
  };
}
