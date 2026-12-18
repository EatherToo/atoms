import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const root = resolve(process.argv[2] ?? 'dist/host');
const port = Number(process.argv[3] ?? 5190);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('INVALID_PORT');

const types = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.mjs':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8',
  '.json':'application/json; charset=utf-8', '.wasm':'application/wasm',
  '.bin':'application/octet-stream', '.svg':'image/svg+xml',
};

const server = createServer(async (request, response) => {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, {Allow:'GET, HEAD'}).end();
      return;
    }
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    const file = resolve(root, pathname === '/' ? 'index.html' : pathname.slice(1));
    if (!file.startsWith(`${root}${sep}`)) throw new Error('INVALID_PATH');
    if (!(await stat(file)).isFile()) throw new Error('NOT_FOUND');
    const data = await readFile(file);
    response.writeHead(200, {
      'Content-Type':types[extname(file)] ?? 'application/octet-stream',
      'Content-Length':data.length,
      'Cross-Origin-Opener-Policy':'same-origin',
      'Cross-Origin-Embedder-Policy':'require-corp',
      'Cross-Origin-Resource-Policy':'cross-origin',
      'Referrer-Policy':'same-origin',
      'X-Content-Type-Options':'nosniff',
      'Cache-Control':'no-store',
      ...(pathname === '/sw.js' ? {'Service-Worker-Allowed':'/'} : {}),
    });
    response.end(request.method === 'HEAD' ? undefined : data);
  } catch {
    if (!response.headersSent) response.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'});
    response.end('Not found');
  }
});
server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`Atoms Vivari static host: http://127.0.0.1:${port}/\n`);
});
