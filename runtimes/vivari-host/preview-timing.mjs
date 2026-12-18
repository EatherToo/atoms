import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { build } from './build.mjs';

const template = process.argv[2] ?? 'frontend';
assert.ok(['frontend', 'fullstack'].includes(template));
const studio = 'http://127.0.0.1:25273';
const host = 'http://127.0.0.1:25290';
const preview = 'http://127.0.0.1:25291';
await build(studio, preview, 'dist/preview-timing');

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
<script>
const hostOrigin = ${JSON.stringify(host)};
const frames = {}, ports = {};
window.startPreview = (session, files) => new Promise((resolve, reject) => {
  const frame = document.createElement('iframe');
  frame.allow = 'cross-origin-isolated';
  frame.sandbox = 'allow-same-origin allow-scripts allow-forms';
  frame.style.cssText = 'width:1100px;height:760px';
  const time0 = performance.now();
  const stages = [];
  window.addEventListener('message', function handshake(event) {
    if (event.origin !== hostOrigin || event.source !== frame.contentWindow ||
        event.data?.type !== 'atoms:host' || event.data.session !== session) return;
    window.removeEventListener('message', handshake);
    const channel = new MessageChannel();
    ports[session] = channel.port1;
    channel.port1.onmessage = ({data}) => {
      if (data.session !== session) return;
      console.log('preview-stage', data.stage, data.code || '');
      stages.push({stage:data.stage, ms:Math.round(performance.now() - time0)});
      if (data.stage === 'ready') resolve(stages);
      if (data.stage === 'error') reject(new Error(data.code || 'PREVIEW_ERROR'));
    };
    frame.contentWindow.postMessage({type:'atoms:init',session,revision:1,files}, hostOrigin, [channel.port2]);
  });
  frame.src = hostOrigin + '/#' + session;
  frames[session] = frame;
  document.body.append(frame);
});
window.disposePreview = session => {
  ports[session]?.postMessage({type:'dispose'});
  ports[session]?.close();
  frames[session]?.remove();
};
</script>`;

const servers = [studio, host, preview].map(origin => createServer(async (request, response) => {
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  response.setHeader('Referrer-Policy', 'same-origin');
  const path = new URL(request.url, origin).pathname;
  response.setHeader('Content-Type', /\.m?js$/.test(path) ? 'text/javascript' : path.endsWith('.bin') ? 'application/octet-stream' : 'text/html');
  try {
    response.end(origin === studio ? entry : await readFile(`dist/preview-timing${path === '/' ? '/index.html' : path}`));
  } catch {
    response.writeHead(404).end();
  }
}).listen(Number(new URL(origin).port), '127.0.0.1'));

let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  const logs = [];
  page.on('console', message => {
    const text = message.text();
    logs.push(text);
    if (/atoms-preview-cache|failed|error|preview-stage/i.test(text)) console.error('[preview console]', text.slice(0, 1000));
  });
  page.on('response', async response => {
    if (response.status() >= 400) {
      const body = await response.text().catch(() => "");
      console.error('[preview HTTP]', response.status(), response.url(), body.slice(0, 1200));
      if (response.url().includes('/preview/5173/')) {
        setTimeout(async () => {
          for (const frame of page.frames()) {
            if (!frame.url().includes('/preview/5173/')) continue;
            console.error('[preview frame]', frame.url(), await frame.evaluate(() => document.body?.innerText).catch(error => String(error)));
          }
        }, 1500);
      }
    }
  });
  page.on('pageerror', error => console.error('[preview pageerror]', error.message));
  await page.goto(studio);
  const run = async session => {
    console.error('starting', session);
    const started = Date.now();
    let timer;
    const stages = await Promise.race([
      page.evaluate(({session, files}) => window.startPreview(session, files), {session, files}),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('preview timeout: ' + session)), 600000); }),
    ]).finally(() => clearTimeout(timer));
    console.error('ready', session, Date.now() - started);
    return {ms: Date.now() - started, stages};
  };
  const first = await run('preview-1');
  await page.evaluate(() => window.disposePreview('preview-1'));
  await page.waitForTimeout(1500);
  logs.length = 0;
  const second = await run('preview-2');
  const restored = logs.filter(line => line.includes('atoms-preview-cache restored'));
  assert.ok(restored.length, 'second open did not hit the dependency cache');
  assert.ok(second.ms < first.ms * 0.75, `second open was not at least 25% faster: ${first.ms}ms -> ${second.ms}ms`);
  console.log(JSON.stringify({template, firstMs:first.ms, secondMs:second.ms, speedup:(first.ms/second.ms).toFixed(2), firstStages:first.stages, secondStages:second.stages, cache:restored}, null, 2));
} finally {
  await browser?.close();
  servers.forEach(server => server.close());
}
