import { Vivari } from './sdk.js';
import config from './config.mjs';
import { buildProject, fault, startProject } from './runtime.mjs';

const frame = document.querySelector('iframe');
const session = location.hash.slice(1);
const ctrl = new AbortController();
let vm, detach, channel;
function close() {
  ctrl.abort();
  detach?.();
  vm?.teardown();
  channel?.close();
}
addEventListener('pagehide', close);

async function run(event) {
  if (event.origin !== config.studio || event.source !== parent ||
      !['atoms:init', 'atoms:build'].includes(event.data?.type) ||
      event.data.session !== session || event.ports.length !== 1 || channel) return;
  channel = event.ports[0];
  const {files, revision} = event.data;
  const build = event.data.type === 'atoms:build';
  const status = (stage, code) => channel.postMessage({session, revision, stage, code});
  function fail(code) {
    if (ctrl.signal.aborted) return;
    status('error', code);
    close();
  }
  channel.onmessage = e => { if (e.data?.type === 'dispose') close(); };
  try {
    if (!crossOriginIsolated || !navigator.serviceWorker) throw fault('ERR_NOT_ISOLATED');
    status('booting');
    vm = await Vivari.boot({previewOrigin:config.preview, signal:ctrl.signal, depCache:true});
    vm.on('error', error => fail(error.code));
    if (!build) detach = vm.attachPreview(frame);
    if (build) {
      const result = await buildProject(vm, files, stage => status(stage), {
        ...(typeof event.data.apiBase === 'string' && event.data.apiBase ? { apiBase: event.data.apiBase } : {}),
      });
      channel.postMessage({session, revision, stage: 'result', result});
      return;
    }
    const path = 'packages/web/index.html';
    if (typeof files?.[path] !== 'string') throw fault('INVALID_PROJECT');
    const health = Object.hasOwn(files,'packages/api/package.json');
    const probe = `<script type="module">
      const send = type => parent.postMessage({type}, ${JSON.stringify(location.origin)});
      async function check() {
        if (!document.querySelector('#root')?.hasChildNodes()) return setTimeout(check, 100);
        if (${health}) {
          const response = await fetch('/api/health');
          if (!response.ok || !(await response.json()).ok) throw new Error('health');
        }
        send('atoms:rendered');
      }
      check().catch(() => send('atoms:health-error'));
    </script>`;
    const {url, exit} = await startProject(vm, {...files, [path]:files[path]+probe}, status);
    if (new URL(url).origin !== config.preview) throw fault('WRONG_PREVIEW_ORIGIN');
    exit.then(() => fail('DEV_EXIT'));
    addEventListener('message', e => {
      if (e.origin !== config.preview || e.source !== frame.contentWindow) return;
      if (e.data?.type === 'atoms:rendered') status('ready');
      if (e.data?.type === 'atoms:health-error') fail('API_HEALTH_FAILED');
    }, {signal:ctrl.signal});
    frame.src = url;
  } catch (error) {
    console.error('atoms-vivari', error?.code || 'BOOT_FAILED', error?.message || '');
    fail(error?.code || 'BOOT_FAILED');
  }
}
if (location.origin !== config.studio && location.origin !== config.preview && session) {
  addEventListener('message', run, {signal:ctrl.signal});
  parent.postMessage({type:'atoms:host',session},config.studio);
}
