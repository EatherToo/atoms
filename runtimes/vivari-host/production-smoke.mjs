import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { build } from './build.mjs';

const template = process.argv[2];
assert.ok(['frontend', 'fullstack'].includes(template), 'usage: node production-smoke.mjs frontend|fullstack');
const studio = 'http://127.0.0.1:25273';
const host = 'http://127.0.0.1:25290';
const preview = 'http://127.0.0.1:25291';
await build(studio, preview, 'dist/production-smoke');

const files = {};
async function scan(path = '') {
  const root = `../../templates/${template}/`;
  for (const item of await readdir(root + path, { withFileTypes: true })) {
    if (item.name.startsWith('.') || ['node_modules', 'dist'].includes(item.name)) continue;
    if (item.isDirectory()) await scan(`${path}${item.name}/`);
    if (item.isFile()) files[`${path}${item.name}`] = await readFile(root + path + item.name, 'utf8');
  }
}
await scan();
const entry = `<!doctype html><meta charset="utf-8">
<iframe allow="cross-origin-isolated" sandbox="allow-same-origin allow-scripts allow-forms" src="${host}/#smoke"></iframe>
<script>
addEventListener('message', event => {
  if (event.origin !== '${host}' || event.data.type !== 'atoms:host') return;
  const port = new MessageChannel();
  port.port1.onmessage = ({ data }) => {
    if (data.stage === 'result' || data.stage === 'error') window.result = data;
  };
  event.source.postMessage({ type: 'atoms:build', session: 'smoke', revision: 1,
    files: ${JSON.stringify(files).replaceAll('<', '\\u003c')} }, event.origin, [port.port2]);
});
</script>`;
const servers = [studio, host, preview].map(origin => createServer(async (request, response) => {
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  response.setHeader('Referrer-Policy', 'same-origin');
  const path = new URL(request.url, origin).pathname;
  response.setHeader('Content-Type', /\.m?js$/.test(path) ? 'text/javascript' : path.endsWith('.bin') ? 'application/octet-stream' : 'text/html');
  try {
    response.end(origin === studio ? entry : await readFile(`dist/production-smoke${path === '/' ? '/index.html' : path}`));
  } catch {
    response.writeHead(404).end();
  }
}).listen(Number(new URL(origin).port), '127.0.0.1'));

let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  page.on('pageerror', error => console.error('pageerror:', error.message));
  await page.goto(studio);
  await page.waitForFunction(() => window.result?.stage === 'result' || window.result?.stage === 'error', undefined, { timeout: 300000 });
  const result = await page.evaluate(() => {
    const data = window.result;
    if (data.stage === 'error') return { stage: data.stage, code: data.code };
    const { webFiles, worker, migrations, template } = data.result;
    return {
      stage: data.stage,
      template,
      web: webFiles.map(file => ({
        path: file.path, size: file.size, sha256: file.sha256,
        head: new TextDecoder().decode(file.bytes.slice(0, 700)),
      })),
      worker: worker && { path: worker.path, size: worker.size, sha256: worker.sha256,
        head: new TextDecoder().decode(worker.bytes.slice(0, 500)) },
      migrations: migrations?.map(item => ({ id: item.id, size: item.size })),
    };
  });
  assert.equal(result.stage, 'result', JSON.stringify(result));
  assert.equal(result.template, template);
  const html = result.web.find(file => file.path === 'index.html');
  assert(html, 'missing index.html');
  assert(!html.head.includes('atoms:rendered') && !html.head.includes('previewApi'));
  assert(result.web.some(file => file.path.startsWith('assets/') && file.path.endsWith('.js')));
  if (template === 'fullstack') {
    assert.equal(result.worker?.path, 'worker.js');
    assert(result.worker.size > 1000);
    assert(!/^\s*import\s/m.test(result.worker.head));
    assert(result.migrations?.some(item => item.id === '0001_tasks'));
  } else {
    assert.equal(result.worker, undefined);
  }
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser?.close();
  servers.forEach(server => server.close());
}
