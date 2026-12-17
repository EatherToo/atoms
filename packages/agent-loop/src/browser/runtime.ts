import { assertJson, errorMessage, SDKError } from '../contracts.js';
import type { ToolResult } from '../contracts.js';
import type { BrowserRuntimeBridge } from './host.js';
import { safeSkillPath } from '../skills.js';
import { parse } from 'acorn';

interface SyntaxNode { type: string; start: number; end: number; [key: string]: unknown }
/** Converts standalone ESM exports using AST ranges; generated code is evaluated only in the sandbox Worker. */
export function compileBrowserScript(source: string): string {
  const program = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }) as unknown as SyntaxNode & { body: SyntaxNode[] };
  const inspect = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(inspect); return; }
    const node = value as SyntaxNode;
    if (['ImportDeclaration', 'ImportExpression', 'ExportAllDeclaration', 'MetaProperty'].includes(node.type)) throw new SDKError('UNSUPPORTED_SCRIPT_IMPORT', 'Browser scripts are standalone modules; imports are not supported');
    Object.values(value).forEach(inspect);
  };
  inspect(program);
  const replacements: Array<{ start: number; end: number; text: string }> = [];
  let entry: string | undefined;
  for (const statement of program.body) {
    if (statement.type === 'ExportDefaultDeclaration') {
      const declaration = statement.declaration as SyntaxNode;
      const id = declaration.id as { name: string } | undefined;
      if (declaration.type === 'FunctionDeclaration' && id?.name) {
        entry = id.name;
        replacements.push({ start: statement.start, end: declaration.start, text: '' });
      } else {
        entry = `__flash_${crypto.randomUUID().replaceAll('-', '')}`;
        replacements.push({ start: statement.start, end: declaration.start, text: `const ${entry} = ` });
      }
    }
    if (statement.type === 'ExportNamedDeclaration') {
      if (statement.source) throw new SDKError('UNSUPPORTED_SCRIPT_IMPORT', 'Re-exports are not supported');
      const declaration = statement.declaration as SyntaxNode | null;
      if (declaration) {
        replacements.push({ start: statement.start, end: declaration.start, text: '' });
        if ((declaration.id as { name?: string } | undefined)?.name === 'run') entry = 'run';
        if ((declaration.declarations as Array<{ id: { name?: string } }> | undefined)?.some(d => d.id.name === 'run')) entry = 'run';
      } else {
        for (const specifier of statement.specifiers as Array<{ exported: { name?: string; value?: string }; local: { name: string } }>) {
          if ((specifier.exported.name ?? specifier.exported.value) === 'run') entry = specifier.local.name;
        }
        replacements.push({ start: statement.start, end: statement.end, text: '' });
      }
    }
  }
  if (!entry) throw new SDKError('SCRIPT_ENTRY', 'Script must export run or a default function entry');
  let compiled = source;
  for (const edit of replacements.sort((a, b) => b.start - a.start)) compiled = compiled.slice(0, edit.start) + edit.text + compiled.slice(edit.end);
  return `"use strict";\n${compiled}\n;return ${entry};`;
}

/** Runs only inside an opaque-origin sandbox frame. Must remain closure-free. */
function sandboxBootstrap(): void {
  window.addEventListener('message', function initialize(event: MessageEvent) {
    if (event.source !== parent || event.data?.type !== 'flash.runtime.init' || event.ports.length !== 1) return;
    window.removeEventListener('message', initialize);
    const port = event.ports[0]!;
    let worker: Worker | undefined;
    let workerUrl: string | undefined;
    const stop = () => { worker?.terminate(); if (workerUrl) URL.revokeObjectURL(workerUrl); };
    port.onmessage = event => {
      if (event.data?.type === 'cancel') { stop(); port.postMessage({ type: 'cancelled' }); return; }
      if (event.data?.type !== 'run') return;
      const request = event.data.request;
      const source = `
        self.onmessage = async event => {
          try {
            const { compiled, args, files } = event.data;
            const run = (new Function(compiled))();
            if(typeof run !== 'function') throw new Error('Script must export run(args, ctx) or a default function');
            const value = await run(args, {
              readResource(path) {
                if(!Object.hasOwn(files,path)) throw new Error('Unknown package resource');
                return files[path];
              },
              log(value) { self.postMessage({type:'progress',value}); }
            });
            self.postMessage({type:'result',value:value === undefined ? null : value});
          } catch(error) {
            self.postMessage({type:'error',error:error instanceof Error ? error.message : String(error)});
          }
        };
      `;
      workerUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      try {
        worker = new Worker(workerUrl);
        worker.onmessage = event => port.postMessage(event.data);
        worker.onerror = event => { port.postMessage({ type: 'error', error: event.message || 'Sandbox Worker failed before returning a result' }); stop(); };
        worker.postMessage({ compiled: request.compiled, args: request.args, files: request.files });
      } catch (error) { port.postMessage({ type: 'error', error: error instanceof Error ? error.message : String(error) }); stop(); }
    };
    port.start(); port.postMessage({ type: 'ready' });
  });
}

export function createSandboxDocument(): string {
  const csp = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><script>(${sandboxBootstrap.toString()})()</script>`;
}

/**
 * The Agent's credential-bearing worker is never used for generated code.
 * Each invocation owns an opaque frame and its own disposable computation worker.
 */
export function createSandboxRuntime(options: { timeoutMs?: number; url?: string; container?: HTMLElement } = {}): BrowserRuntimeBridge {
  return {
    async runScript(request, context): Promise<ToolResult> {
      if (typeof document === 'undefined') throw new SDKError('UNSUPPORTED_RUNTIME', 'Browser DOM isolation is required');
      assertJson(request, 3 * 1024 * 1024);
      safeSkillPath(request.entry);
      if (!Object.hasOwn(request.files, request.entry)) throw new SDKError('SCRIPT_NOT_FOUND', 'Missing entry module');
      const compiled = compileBrowserScript(request.files[request.entry]!);
      const wireRequest = { files: request.files, entry: request.entry, args: request.args, invocationId: request.invocationId, compiled };
      if (context.signal.aborted) return { outcome: 'cancelled', content: 'Cancelled before starting script' };
      return new Promise(resolve => {
        const frame = document.createElement('iframe');
        frame.sandbox.add('allow-scripts'); frame.hidden = true; frame.title = 'Isolated script runtime';
        const channel = new MessageChannel();
        let settled = false;
        const cleanup = () => {
          clearTimeout(timer);
          context.signal.removeEventListener('abort', cancel);
          channel.port1.close(); channel.port2.close(); frame.remove();
        };
        const finish = (result: ToolResult) => {
          if (settled) return;
          settled = true; cleanup(); resolve(result);
        };
        const cancel = () => {
          channel.port1.postMessage({ type: 'cancel' });
          finish({ outcome: 'cancelled', content: 'Script cancelled; isolated runtime destroyed' });
        };
        const timer = setTimeout(() => {
          channel.port1.postMessage({ type: 'cancel' });
          finish({ outcome: 'cancelled', content: 'Script deadline exceeded; isolated runtime destroyed' });
        }, options.timeoutMs ?? 10_000);
        context.signal.addEventListener('abort', cancel, { once: true });
        channel.port1.onmessage = event => {
          if (settled) return;
          try {
            assertJson(event.data, 1_048_576);
            const data = event.data;
            if (!data || typeof data !== 'object' || Array.isArray(data)) return;
            if (data.type === 'ready') channel.port1.postMessage({ type: 'run', request: wireRequest });
            else if (data.type === 'progress') {
              try { assertJson(data.value, 2000); context.emitProgress(data.value); } catch { /* untrusted log ignored */ }
            } else if (data.type === 'result') finish({ outcome: 'succeeded', content: JSON.stringify(data.value), data: data.value });
            else if (data.type === 'error') finish({ outcome: 'failed', content: String(data.error) });
            else if (data.type === 'cancelled') finish({ outcome: 'cancelled', content: 'Script cancelled' });
          } catch (error) { finish({ outcome: 'failed', content: errorMessage(error) }); }
        };
        channel.port1.start();
        frame.onload = () => {
          if (!settled) frame.contentWindow?.postMessage({ type: 'flash.runtime.init', version: 1 }, '*', [channel.port2]);
        };
        if (options.url) frame.src = options.url;
        else frame.srcdoc = createSandboxDocument();
        (options.container ?? document.body).append(frame);
      });
    }
  };
}
