import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { connectMcpHttp, connectMcpTransport } from '../mcp.js';
import type { McpConnector } from '../mcp.js';
import { safeEnvironment, terminateOwnedProcessTree } from './process.js';

export function createNodeMcpConnector(): McpConnector {
  return async (config, context) => {
    if (config.transport === 'streamable-http') return connectMcpHttp(config, context);
    const transport = new StdioClientTransport({
      command: config.command, args: [...(config.args ?? [])],
      ...(config.cwd ? { cwd: config.cwd } : {}),
      env: safeEnvironment(config.env), stderr: 'pipe', maxBufferSize: 5 * 1024 * 1024
    });
    // Drain stderr without leaking process output, environment or credentials to stdout.
    let diagnostics = '';
    transport.stderr?.on('data', (chunk: Buffer) => { diagnostics = (diagnostics + chunk.toString('utf8')).slice(-131_072); });
    const connection = await connectMcpTransport(transport, context);
    const close = connection.close.bind(connection);
    let closing: Promise<void> | undefined;
    connection.close = () => closing ??= (async () => {
      const pid = transport.pid;
      if (pid) await terminateOwnedProcessTree(pid, 'SIGTERM');
      await close();
      diagnostics = '';
    })();
    return connection;
  };
}
