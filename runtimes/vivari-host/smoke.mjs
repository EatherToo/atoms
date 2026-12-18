import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { build } from './build.mjs';
import assert from 'node:assert/strict';

const studio = 'http://127.0.0.1:25173';
const preview = 'http://127.0.0.1:25191';
const host = 'http://127.0.0.1:25190';
await build(studio, preview, 'dist/smoke');
let files = {
  'package.json':JSON.stringify({name:'smoke',private:true,scripts:{dev:'node serve.cjs'}}),
  'packages/web/index.html':'<!doctype html><div id="root">real Vivari HTTP</div>',
  'serve.cjs':`const http=require('node:http');const fs=require('node:fs');
    http.createServer((req,res)=>{res.setHeader('content-type','text/html');res.end(fs.readFileSync('packages/web/index.html'))}).listen(5173)`,
};
const template = process.argv[2];
if (template) {
  assert.ok(['frontend','fullstack'].includes(template));
  files = {};
  async function scan(path='') {
    const root=`../../templates/${template}/`;
    for (const item of await readdir(root+path, {withFileTypes:true})) {
      if (item.name.startsWith('.') || ['node_modules','dist'].includes(item.name)) continue;
      if (item.isDirectory()) await scan(path+item.name+'/');
      if (item.isFile()) files[path+item.name] = await readFile(root+path+item.name, 'utf8');
    }
  }
  await scan();
}
const entry = `<!doctype html><meta charset="utf-8"><iframe allow="cross-origin-isolated" sandbox="allow-same-origin allow-scripts allow-forms" src="${host}/#smoke"></iframe>
<script>addEventListener('message', e=>{
  if(e.origin!=='${host}' || e.data.type!=='atoms:host')return;
  const ch=new MessageChannel();
  ch.port1.onmessage=({data})=>{console.log(JSON.stringify(data));window.result=data};
  e.source.postMessage({type:'atoms:init',session:'smoke',revision:1,files:${JSON.stringify(files).replaceAll('<','\\u003c')}},e.origin,[ch.port2]);
})</script>`;
const servers = [studio,host,preview].map(origin=>createServer(async(req,res)=>{
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
  res.setHeader('Cross-Origin-Resource-Policy','cross-origin');
  const path=new URL(req.url,origin).pathname;
  res.setHeader('content-type',/\.m?js$/.test(path)?'text/javascript':path.endsWith('.bin')?'application/octet-stream':'text/html');
  try {
    if (path === '/runtime.mjs') {
      res.end((await readFile('dist/smoke/runtime.mjs','utf8')).replace('/* Keep process output out of Studio. */', 'console.log(_chunk)'));
    } else res.end(origin===studio ? entry : await readFile('dist/smoke'+(path==='/'?'/index.html':path)));
  }
  catch {res.writeHead(404).end()}
}).listen(Number(new URL(origin).port),'127.0.0.1'));
let browser;
try {
  browser = await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage();
  page.on('console',m=>{if (!/Progress:|patch did NOT|\[96mdev|\[32m\+/.test(m.text())) console.log(m.text().slice(0,400))});
  page.on('pageerror',e=>console.error(e.message));
  page.on('requestfailed',r=>console.error(new URL(r.url()).pathname,r.failure()?.errorText));
  page.on('response',r=>{if (r.status()>=400) console.error('HTTP',r.status(),r.url());});
  page.on('request',r=>{if (new URL(r.url()).pathname.startsWith('/@fs/')) console.error('REQ',r.url(),JSON.stringify(r.headers()));});
  await page.goto(studio);
  await page.waitForFunction(()=>['ready','error'].includes(window.result?.stage),undefined,{timeout:120000}).catch(async error=>{
    console.error('preview frames',page.frames().map(frame=>frame.url()));
    console.error('preview body',await page.frames().at(-1)?.locator('body').innerText().catch(()=>''));
    throw error;
  });
  assert.equal(await page.evaluate(()=>window.result.stage),'ready');
  const app=page.frames().find(f=>f.url().startsWith(preview+'/preview/'));
  if (template) {
    await app.getByRole('button',{name:'新建任务'}).click();
    await app.getByRole('dialog').waitFor();
  } else assert.equal(await app.locator('#root').textContent(),'real Vivari HTTP');
} finally {
  await browser?.close();
  servers.forEach(server=>server.close());
}
