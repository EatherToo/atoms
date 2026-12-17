import { jsonData, SDKError } from './contracts.js';
import type { AgentTool } from './contracts.js';
import { defineTool } from './tools.js';
import type { Workspace } from './workspace.js';

function schema(properties: Record<string, unknown>, required: string[]) { return { type: 'object', properties, required, additionalProperties: false }; }
/** Glob matching with memoization, avoiding user-controlled regular expressions. */
export function matchGlob(pattern: string, path: string): boolean {
  if (pattern.length > 200 || path.length > 1024) return false;
  const memo = new Map<string, boolean>();
  const match = (p: number, s: number): boolean => {
    const key = `${p}:${s}`;
    if (memo.has(key)) return memo.get(key)!;
    let result: boolean;
    if (p === pattern.length) result = s === path.length;
    else if (pattern.startsWith('**/', p)) result = match(p + 3, s) || (s < path.length && match(p, s + 1));
    else if (pattern.startsWith('**', p)) result = match(p + 2, s) || (s < path.length && match(p, s + 1));
    else if (pattern[p] === '*') result = match(p + 1, s) || (s < path.length && path[s] !== '/' && match(p, s + 1));
    else result = s < path.length && (pattern[p] === path[s] || (pattern[p] === '?' && path[s] !== '/')) && match(p + 1, s + 1);
    memo.set(key, result); return result;
  };
  return match(0, 0);
}
export function createWorkspaceTools(workspace: Workspace): AgentTool[] {
  return [
    defineTool({ name: 'list_files', description: 'List project paths and current revision.', inputSchema: schema({}, []),
      execution: 'parallel', effect: 'read', execute: async () => ({ outcome: 'succeeded', content: JSON.stringify(await workspace.listFiles()) }) }),
    defineTool<{ paths: string[] }>({ name: 'read_files', description: 'Read project text files and content hashes.',
      inputSchema: schema({ paths: { type: 'array', items: { type: 'string', maxLength: 200 }, minItems: 1, maxItems: 20 } }, ['paths']),
      execution: 'parallel', effect: 'read',
      execute: async i => ({ outcome: 'succeeded', content: JSON.stringify({ ...(await workspace.listFiles()), contents: await workspace.readFiles(i.paths) }) })
    }) as AgentTool,
    defineTool<{ expectedRevision: string; files: { path: string; content: string }[] }>({
      name: 'write_files', description: 'Update files using expectedRevision; Node batches can be partial and are not filesystem transactions.',
      inputSchema: schema({ expectedRevision: { type: 'string' }, files: { type: 'array', minItems: 1, maxItems: 20, items: schema({ path: { type: 'string', maxLength: 200 }, content: { type: 'string', maxLength: 262144 } }, ['path', 'content']) } }, ['expectedRevision', 'files']),
      execution: 'exclusive', effect: 'write', cancellation: 'managed',
      execute: async (i, ctx) => {
        ctx.signal.throwIfAborted();
        const receipt = await workspace.applyChanges({ ...i, operationId: ctx.invocationId });
        return { outcome: receipt.outcome, content: JSON.stringify(receipt), effectReceipt: jsonData(receipt) };
      }
    }) as AgentTool,
    defineTool<{ path: string; expectedHash: string; oldText: string; newText: string }>({
      name: 'edit_file', description: 'Replace exactly one text occurrence after checking the current file hash.',
      inputSchema: schema({ path: { type: 'string' }, expectedHash: { type: 'string' }, oldText: { type: 'string', minLength: 1 }, newText: { type: 'string' } }, ['path', 'expectedHash', 'oldText', 'newText']),
      execution: 'exclusive', effect: 'write', cancellation: 'managed',
      execute: async (i, ctx) => {
        const [file] = await workspace.readFiles([i.path]);
        if (!file || file.hash !== i.expectedHash) throw new SDKError('REVISION_CONFLICT', 'File content hash changed');
        if (file.content.split(i.oldText).length !== 2) throw new SDKError('EDIT_CONFLICT', 'Expected exactly one matching occurrence');
        const state = await workspace.listFiles();
        ctx.signal.throwIfAborted();
        const result = await workspace.applyChanges({ operationId: ctx.invocationId, expectedRevision: state.revision, files: [{ path: i.path, content: file.content.replace(i.oldText, i.newText) }] });
        return { outcome: result.outcome, content: JSON.stringify(result), effectReceipt: jsonData(result) };
      }
    }) as AgentTool,
    defineTool<{ pattern: string }>({
      name: 'glob', description: 'Match project paths using *, ** and ?.',
      inputSchema: schema({ pattern: { type: 'string', maxLength: 200 } }, ['pattern']), execution: 'parallel', effect: 'read',
      execute: async i => ({ outcome: 'succeeded', content: JSON.stringify((await workspace.listFiles()).files.filter(path => matchGlob(i.pattern, path))) })
    }) as AgentTool,
    defineTool<{ query: string; include?: string }>({
      name: 'grep', description: 'Search for literal text in bounded project files. User regular expressions are not executed.',
      inputSchema: schema({ query: { type: 'string', minLength: 1, maxLength: 200 }, include: { type: 'string', maxLength: 200 } }, ['query']),
      execution: 'parallel', effect: 'read',
      execute: async i => {
        const hits: Array<{ path: string; line: number; text: string }> = [];
        for (const path of (await workspace.listFiles()).files.filter(p => matchGlob(i.include ?? '**', p))) {
          try {
            const [file] = await workspace.readFiles([path]);
            for (const [index, line] of file!.content.split('\n').entries()) {
              if (line.includes(i.query)) hits.push({ path, line: index + 1, text: line.slice(0, 500) });
              if (hits.length >= 100) return { outcome: 'succeeded', content: JSON.stringify({ hits, truncated: true }) };
            }
          } catch (error) { if (!(error instanceof SDKError && error.code === 'FILE_LIMIT')) throw error; }
        }
        return { outcome: 'succeeded', content: JSON.stringify({ hits, truncated: false }) };
      }
    }) as AgentTool
  ];
}
