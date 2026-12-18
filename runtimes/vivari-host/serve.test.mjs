import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { build } from './build.mjs';

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('serves the host document at / with isolation headers and a JavaScript MIME type', async t => {
  await build('http://localhost:5173', 'http://localhost:5191', 'dist/serve-test');
  const child = spawn(process.execPath, ['serve.mjs', 'dist/serve-test', String(await freePort())], {
    cwd: import.meta.dirname, stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  let origin;
  await new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      const match = /http:\/\/127\.0\.0\.1:(\d+)/.exec(String(chunk));
      if (match) { origin = `http://127.0.0.1:${match[1]}`; resolve(); }
    });
    child.once('exit', code => reject(new Error(`serve exited ${code}`)));
  });
  const root = await fetch(`${origin}/`);
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-type') ?? '', /^text\/html/);
  assert.equal(root.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(root.headers.get('cross-origin-embedder-policy'), 'require-corp');
  assert.equal(root.headers.get('referrer-policy'), 'same-origin');
  const module = await fetch(`${origin}/host.mjs`);
  assert.equal(module.status, 200);
  assert.match(module.headers.get('content-type') ?? '', /^text\/javascript/);
});
