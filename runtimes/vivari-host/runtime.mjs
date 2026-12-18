export function fault(code) {
  return Object.assign(new Error(code), { code });
}

export function projectTree(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files) ||
      !Object.hasOwn(files, 'package.json') || Object.keys(files).length > 500) throw fault('INVALID_PROJECT');
  const tree = Object.create(null);
  const encoder = new TextEncoder();
  let size = 0;
  for (const [path, contents] of Object.entries(files)) {
    const parts = path.split('/');
    if (typeof contents !== 'string' || parts.length > 32 || path.length > 512 ||
        parts.some(p => !p || p === '.' || p === '..' || /[\\:\x00-\x1f]/.test(p) ||
          ['node_modules', 'dist', '.git', '__proto__', 'prototype', 'constructor'].includes(p))) {
      throw fault('INVALID_PROJECT');
    }
    size += encoder.encode(contents).length;
    if (size > 5 * 1024 * 1024) throw fault('INVALID_PROJECT');
    const leaf = parts.pop();
    let parent = tree;
    for (const key of parts) {
      parent[key] ??= { directory: Object.create(null) };
      parent = parent[key].directory;
      if (!parent) throw fault('INVALID_PROJECT');
    }
    if (parent[leaf]) throw fault('INVALID_PROJECT');
    parent[leaf] = { file: { contents } };
  }
  return tree;
}

async function drain(stream) {
  for await (const _chunk of stream) { /* Keep process output out of Studio. */ }
}

export async function startProject(vm, files, status) {
  const cwd = '/app';
  const previewBase = '/preview/5173/';
  if (typeof vm.internal?.setKeepPrefixPorts !== 'function') throw fault('SDK_UNSUPPORTED');
  vm.internal.setKeepPrefixPorts([5173]);
  files = browserPreviewFiles(files);
  if (files['pnpm-lock.yaml']) files = { ...files, 'pnpm-lock.yaml': browserLock(files['pnpm-lock.yaml']) };
  // Rebuild the project tree from the requested snapshot so deleted files do not
  // leak between revisions. The dependency cache is keyed by the lockfile hash.
  await vm.fs.rm('/app', { recursive: true, force: true });
  await vm.mount({ app: { directory: projectTree(files) } });
  status('installing');
  const args = ['install', '--ignore-scripts'];
  if (files['pnpm-lock.yaml']) args.push('--frozen-lockfile');
  const restored = await vm.ensureDeps('/app');
  console.debug('atoms-preview-cache', restored.status);
  // depCache restores the root node_modules. pnpm workspaces also have
  // package-level node_modules (their dependency symlinks), so let pnpm
  // finish the links from the already-persisted local store without network.
  if (restored.status === 'restored') args.push('--offline');
  if (restored.status !== 'present') {
    const install = await vm.spawn('pnpm', args, { cwd });
    void drain(install.output).catch(() => {});
    if (await install.exit !== 0) throw fault('INSTALL_FAILED');
  }
  status('starting');
  const listening = vm.once('server-ready');
  const dev = await vm.spawn('pnpm', [
    '--filter', '@app/web', 'exec', 'vite',
    '--base', previewBase, '--host', '127.0.0.1', '--port', '5173', '--strictPort',
  ], { cwd });
  void drain(dev.output).catch(() => {});
  const [port, url] = await Promise.race([listening, dev.exit.then(() => { throw fault('DEV_EXIT'); })]);
  if (port !== 5173) throw fault('WRONG_PORT');
  return { url, exit: dev.exit };
}

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map(value => value.toString(16).padStart(2, '0')).join('');
}

async function readTree(vm, root, prefix = '') {
  const files = [];
  const entries = await vm.fs.readdir(root, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const path = `${prefix}${entry.name}`;
    const source = `${root}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await readTree(vm, source, `${path}/`));
    else if (entry.isFile()) {
      const bytes = await vm.fs.readFile(source);
      if (!(bytes instanceof Uint8Array)) throw fault('INVALID_BUILD_OUTPUT');
      files.push({ path, bytes, size: bytes.byteLength, sha256: await digest(bytes) });
    }
  }
  return files;
}

/**
 * Build from the immutable project snapshot inside Vivari. This runs the
 * templates' Vite production scripts; it never invokes Wrangler's bundler.
 */
export async function buildProject(vm, files, status, options = {}) {
  const template = Object.hasOwn(files, 'packages/api/package.json') ? 'fullstack' : 'frontend';
  files = browserPreviewFiles(files);
  if (files['pnpm-lock.yaml']) files = { ...files, 'pnpm-lock.yaml': browserLock(files['pnpm-lock.yaml']) };
  await vm.fs.rm('/app', { recursive: true, force: true });
  await vm.mount({ app: { directory: projectTree(files) } });
  status('installing');
  const restored = await vm.ensureDeps('/app');
  console.debug('atoms-preview-cache', restored.status);
  const installArgs = ['install', '--ignore-scripts', '--frozen-lockfile'];
  if (restored.status === 'restored') installArgs.push('--offline');
  if (restored.status !== 'present') {
    const install = await vm.spawn('pnpm', installArgs, { cwd: '/app' });
    void drain(install.output).catch(() => {});
    if (await install.exit !== 0) throw fault('INSTALL_FAILED');
  }
  status('building');
  const build = await vm.spawn('pnpm', ['run', 'build'], {
    cwd: '/app',
    ...(options.apiBase ? { env: { VITE_API_BASE: options.apiBase } } : {}),
  });
  void drain(build.output).catch(() => {});
  if (await build.exit !== 0) throw fault('BUILD_FAILED');
  status('collecting');
  const webFiles = await readTree(vm, '/app/packages/web/dist');
  if (!webFiles.some(file => file.path === 'index.html') || webFiles.length > 500) throw fault('INVALID_BUILD_OUTPUT');
  const result = { template, webFiles };
  if (template === 'fullstack') {
    const bytes = await vm.fs.readFile('/app/packages/api/dist/worker.js');
    result.worker = { path: 'worker.js', bytes, size: bytes.byteLength, sha256: await digest(bytes) };
    result.migrations = (await Promise.all(Object.keys(files)
      .filter(path => /^packages\/api\/migrations\/[^/]+\.sql$/.test(path)).sort()
      .map(async path => {
        const sql = files[path];
        const bytes = new TextEncoder().encode(sql);
        return { id: path.slice('packages/api/migrations/'.length, -4), sql, sha256: await digest(bytes), size: bytes.byteLength };
      })));
  }
  return result;
}

// Wrangler pulls native workerd tooling the browser preview never executes.
// Its ~5 MB worker.mjs exceeds Vivari 1.0's shared-window file read on install.
// Keep the source snapshot intact; pnpm installs the trimmed explicit dependency
// graph for this browser session only. Cloud builds still use the full lock.
export function browserPreviewFiles(files) {
  if (!Object.hasOwn(files, 'packages/api/package.json') || !files['pnpm-lock.yaml']) return files;
  const api = JSON.parse(files['packages/api/package.json']);
  if (!api?.devDependencies || !Object.hasOwn(api.devDependencies, 'wrangler')) return files;
  delete api.devDependencies;
  const lock = files['pnpm-lock.yaml'].split('\n');
  const kept = [];
  let inApi = false;
  let skipDev = false;
  for (const line of lock) {
    if (line === '  packages/api:') inApi = true;
    else if (inApi && /^  [^ ]/.test(line)) {
      inApi = false;
      skipDev = false;
    }
    if (inApi && line === '    devDependencies:') {
      skipDev = true;
      continue;
    }
    if (skipDev) {
      if (line.startsWith('      ')) continue;
      skipDev = false;
    }
    kept.push(line);
  }
  return {...files, 'packages/api/package.json':JSON.stringify(api, null, 2) + '\n', 'pnpm-lock.yaml':kept.join('\n')};
}

// A frozen native lock bypasses Vivari's registry packument substitutions.
// Only the in-memory copy uses the matching upstream WASM tarballs.
function browserLock(lock) {
  const aliases = [
    ['rollup@4.71.1','@rollup/wasm-node/-/wasm-node-4.71.1.tgz','J2IYdNaDNeOxJ8/Q5//26woN9GO9cAeiyaYET9HWN8Z9jA3UVjSAR0L5noVp/6qMj7uUlsEFxjKTGyc7lq9ZGw=='],
    ['esbuild@0.28.2','esbuild-wasm/-/esbuild-wasm-0.28.2.tgz','GccVwhv3mmOUVQHCQm2Ox/rby8n/EqUwvZxE6Pjfikrq/lWw9g9WX/u9EykWnpot3Ko6j426DgQdea2xWKIAQA=='],
    ['lightningcss@1.33.0','lightningcss-wasm/-/lightningcss-wasm-1.33.0.tgz','OLAtqEyInBSVWjPrTjpLzcZUMUHO0q+2PFBXKr86nxZOu0P38givj/ZMtRaZ0d38pMTb9wQx+LtaLtHclv+sEA=='],
  ];
  for (const [key,tarball,hash] of aliases) {
    const marker = `  ${key}:\n    resolution: `;
    const start = lock.indexOf(marker);
    if (start === -1) continue;
    lock = lock.slice(0,start+marker.length) + `{integrity: sha512-${hash}, tarball: https://registry.npmjs.org/${tarball}}` + lock.slice(lock.indexOf('\n', start+marker.length));
  }
  return lock.replace('packages:\n', 'packages:\n  napi-wasm@1.1.0:\n    resolution: {integrity: sha512-lHwIAJbmLSjF9VDRm9GoVOy9AGp3aIvkjv+Kvz9h16QR3uSVYH78PNQUnT2U4X53mhlnV2M7wrhibQ3GHicDmg==}\n')
    .replace('snapshots:\n','snapshots:\n  napi-wasm@1.1.0: {}\n')
    .replace('  lightningcss@1.33.0:\n    dependencies:\n','  lightningcss@1.33.0:\n    dependencies:\n      napi-wasm: 1.1.0\n');
}
