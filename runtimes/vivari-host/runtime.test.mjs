import test from 'node:test';
import assert from 'node:assert/strict';
import { browserPreviewFiles, buildProject, projectTree, startProject } from './runtime.mjs';

const files = { 'package.json':'{}', 'packages/web/index.html':'<div id="root"></div>' };
test('mounts nested text files as an SDK FileSystemTree', () => {
  const tree = projectTree(files);
  assert.equal(tree?.packages?.directory.web.directory['index.html'].file.contents, files['packages/web/index.html']);
});
test('rejects unsafe paths and conflicting directories', () => {
  for (const key of ['../x','/bin/z','__proto__/a','node_modules/a','dist/a','packages/web/index.html/a']) {
    assert.throws(() => projectTree({...files, [key]:'bad'}), { code:'INVALID_PROJECT' });
  }
});
test('allows environment and npm config files in a project', () => {
  const tree=projectTree({...files, '.env.local':'A=1', '.npmrc':'node-linker=hoisted'});
  assert.equal(tree['.env.local'].file.contents,'A=1');
  assert.equal(tree['.npmrc'].file.contents,'node-linker=hoisted');
});
test('failed installation never starts a dev server', async () => {
  const calls=[];
  const vm = { internal:{setKeepPrefixPorts:()=>{}}, fs:{rm:async()=>{}}, ensureDeps:async()=>({status:'missing'}), mount:async()=>{}, spawn:async(cmd,args)=>{calls.push([cmd,...args]);return { exit:Promise.resolve(1),output:[] };} };
  await assert.rejects(startProject(vm, files, ()=>{}), {code:'INSTALL_FAILED'});
  assert.equal(calls.length,1);
});
test('a port bind with early process exit is not readiness', async () => {
  const vm={internal:{setKeepPrefixPorts:()=>{}},fs:{rm:async()=>{}},ensureDeps:async()=>({status:'missing'}),mount:async()=>{}, once:()=>new Promise(()=>{}), spawn:async(cmd,args)=>({exit:Promise.resolve(args[0]==='install'?0:1),output:[]})};
  await assert.rejects(startProject(vm, files, ()=>{}), {code:'DEV_EXIT'});
});

test('starts the dev server under the preview prefix registered with Vivari', async () => {
  const calls=[];
  const vm={
    internal:{setKeepPrefixPorts:ports=>calls.push(['prefix',ports])},
    fs:{rm:async path=>calls.push(['rm',path])},
    ensureDeps:async dir=>{calls.push(['ensureDeps',dir]);return {status:'missing'};},
    mount:async()=>{calls.push(['mount']);},
    once:async()=>[5173,'http://preview.invalid/preview/5173/'],
    spawn:async(cmd,args)=>{
      calls.push(['spawn',args]);
      return {exit:args[0]==='install'?Promise.resolve(0):new Promise(()=>{}),output:[]};
    },
  };
  await startProject(vm,files,()=>{});
  assert.deepEqual(calls[0],['prefix',[5173]]);
  assert.ok(calls.some(([kind,args])=>kind==='spawn' && args.includes('--base') && args.includes('/preview/5173/')));
});

test('clears stale project files and installs offline from the restored dependency cache', async () => {
  const calls=[];
  const stages=[];
  const vm={
    internal:{setKeepPrefixPorts:()=>{}},
    fs:{rm:async (path,options)=>calls.push(['rm',path,options])},
    ensureDeps:async dir=>{calls.push(['ensureDeps',dir]);return {status:'restored'};},
    mount:async()=>calls.push(['mount']),
    once:async()=>[5173,'http://preview.invalid/preview/5173/'],
    spawn:async(cmd,args)=>{calls.push(['spawn',args]);return {exit:args[0]==='install'?Promise.resolve(0):new Promise(()=>{}),output:[]};},
  };
  await startProject(vm, files, stage=>stages.push(stage));
  assert.deepEqual(calls[0],['rm','/app',{recursive:true,force:true}]);
  assert.deepEqual(calls[1],['mount']);
  assert.deepEqual(calls[2],['ensureDeps','/app']);
  assert.ok(calls.some(([kind,args])=>kind==='spawn' && args?.[0]==='install' && args.includes('--offline')));
  assert.ok(calls.some(([kind,args])=>kind==='spawn' && args?.includes('--base')));
  assert.deepEqual(stages,['installing','starting']);
});

test('drops Wrangler from an in-memory fullstack preview install without changing the template', () => {
  const source = {
    'package.json':'{}',
    'packages/api/package.json':'{"dependencies":{"hono":"4"},"devDependencies":{"wrangler":"4","@cloudflare/workers-types":"4"}}',
    'packages/web/package.json':'{"devDependencies":{"vite":"7"}}',
    'pnpm-lock.yaml':'importers:\n\n  packages/api:\n    dependencies:\n      hono:\n        specifier: 4\n    devDependencies:\n      wrangler:\n        specifier: 4\n\n  packages/web:\n    devDependencies:\n      vite:\n        specifier: 7\n\npackages:\n  wrangler@4: {}\n',
  };
  const original = JSON.stringify(source);
  const preview = browserPreviewFiles(source);
  assert.equal(JSON.stringify(source), original);
  assert.equal(JSON.parse(preview['packages/api/package.json']).devDependencies, undefined);
  assert.deepEqual(JSON.parse(preview['packages/api/package.json']).dependencies, {hono:'4'});
  assert.ok(!preview['pnpm-lock.yaml'].slice(0,preview['pnpm-lock.yaml'].indexOf('packages:' )).includes('wrangler'));
  assert.ok(preview['pnpm-lock.yaml'].includes('      vite:\n        specifier: 7'));
});

const sourceFiles = {
  'package.json': '{}',
  'packages/api/package.json': '{}',
  'packages/api/migrations/0001_tasks.sql': 'CREATE TABLE tasks (id TEXT);',
};

function buildVm(fsEntries, exitCode = 0, deps = 'missing') {
  const calls = [];
  const envs = [];
  const node = (name, directory = false) => ({
    name, isDirectory: () => directory, isFile: () => !directory,
  });
  const fs = {
    rm: async path => calls.push(['rm',path]),
    readdir: async (path) => {
      if (path === '/app/packages/web/dist') return [node('index.html'), node('assets', true)];
      if (path === '/app/packages/web/dist/assets') return [node('index.js')];
      if (path === '/app/packages/api/dist') return [node('worker.js')];
      throw new Error(`unexpected readdir: ${path}`);
    },
    readFile: async (path) => {
      const value = fsEntries[path];
      if (value === undefined) throw new Error(`missing: ${path}`);
      return new TextEncoder().encode(value);
    },
  };
  return {
    calls, envs, fs,
    internal: { setKeepPrefixPorts: () => {} },
    mount: async () => calls.push(['mount']),
    ensureDeps: async dir => { calls.push(['ensureDeps',dir]); return {status:deps}; },
    spawn: async (cmd, args, options) => {
      calls.push([cmd, ...args, options.cwd]);
      envs.push(options.env);
      return { exit: Promise.resolve(args[0] === 'install' ? 0 : exitCode), output: [] };
    },
  };
}

test('browser production build installs then builds both outputs without Wrangler', async () => {
  const outputs = {
    '/app/packages/web/dist/index.html': '<script src="/assets/index.js"></script>',
    '/app/packages/web/dist/assets/index.js': 'console.log("ready")',
    '/app/packages/api/dist/worker.js': 'export default {fetch(){}}',
  };
  const vm = buildVm(outputs);
  const result = await buildProject(vm, sourceFiles, () => {});
  assert.deepEqual(vm.calls, [
    ['rm','/app'],
    ['mount'],
    ['ensureDeps','/app'],
    ['pnpm', 'install', '--ignore-scripts', '--frozen-lockfile', '/app'],
    ['pnpm', 'run', 'build', '/app'],
  ]);
  assert.equal(result.template, 'fullstack');
  assert.deepEqual(result.webFiles.map(({ path }) => path), ['assets/index.js', 'index.html']);
  assert.equal(result.worker.path, 'worker.js');
  assert.match(result.worker.sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.migrations[0].id, '0001_tasks');
});

test('browser production build passes the published Worker API base to Vite', async () => {
  const outputs = {
    '/app/packages/web/dist/index.html': '<script src="/assets/index.js"></script>',
    '/app/packages/web/dist/assets/index.js': 'console.log("ready")',
    '/app/packages/api/dist/worker.js': 'export default {fetch(){}}',
  };
  const vm = buildVm(outputs);
  await buildProject(vm, sourceFiles, () => {}, {apiBase:'https://atoms-app-abc-api.eathertoo.workers.dev'});
  assert.ok(vm.envs.some(env => env?.VITE_API_BASE === 'https://atoms-app-abc-api.eathertoo.workers.dev'));
});

test('browser production build uses offline install from the restored dependency cache', async () => {
  const outputs = {
    '/app/packages/web/dist/index.html': '<script src="/assets/index.js"></script>',
    '/app/packages/web/dist/assets/index.js': 'console.log("ready")',
    '/app/packages/api/dist/worker.js': 'export default {fetch(){}}',
  };
  const vm = buildVm(outputs, 0, 'restored');
  const result = await buildProject(vm, sourceFiles, () => {});
  assert.ok(vm.calls.some(call => call[0]==='pnpm' && call[1]==='install' && call.includes('--offline')));
  assert.ok(vm.calls.some(call => call[0]==='pnpm' && call[1]==='run' && call[2]==='build'));
  assert.equal(result.template,'fullstack');
});

test('failed browser production build rejects and leaves no deployable artifact object', async () => {
  const vm = buildVm({}, 1);
  await assert.rejects(buildProject(vm, sourceFiles, () => {}), { code: 'BUILD_FAILED' });
  assert.ok(vm.calls.some(args => args.includes('build')));
});
