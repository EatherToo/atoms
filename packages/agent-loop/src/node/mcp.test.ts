import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createNodeMcpConnector } from './mcp.js';

describe('Node stdio MCP', () => {
  it('connects an actual process, calls a tool and reaps the owned server', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'flash-mcp-'));
    const fixture = join(directory, 'server.mjs');
    await writeFile(fixture, `
      import readline from 'node:readline';
      readline.createInterface({input:process.stdin}).on('line', line => {
        const m=JSON.parse(line); if(m.id === undefined)return;
        const results={
          initialize:{protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}},
          'tools/list':{tools:[{name:'pid',inputSchema:{type:'object'}}]},
          'tools/call':{content:[{type:'text',text:String(process.pid)}]}
        };
        process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:results[m.method]??{}})+'\\n');
      });
    `);
    const connection = await createNodeMcpConnector()({ id: 'stdio', transport: 'stdio', command: process.execPath, args: [fixture] }, { signal: new AbortController().signal });
    let pid: number | undefined;
    try {
      expect((await connection.listTools())[0]?.name).toBe('pid');
      const result = await connection.callTool('pid', {}, { invocationId: 'i', runId: 'r', signal: new AbortController().signal, emitProgress() {} });
      pid = Number((result.content![0] as { text: string }).text);
      expect(pid).toBeGreaterThan(0);
    } finally { await connection.close(); await rm(directory, { recursive: true, force: true }); }
    expect(() => process.kill(pid!, 0)).toThrow();
  });
});
