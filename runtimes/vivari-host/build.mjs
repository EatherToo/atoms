import { readFile, writeFile, readdir, mkdir, cp, copyFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { fault } from './runtime.mjs';

// @vivari/core 1.14.1 kernel-worker decodePnpmPack: u32le + JSON index + file bytes.
async function pnpmPack() {
  const root = 'node_modules/pnpm';
  const { version } = JSON.parse(await readFile(`${root}/package.json`, 'utf8'));
  const files = [], chunks = [];
  let offset = 0;
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = `${entry.parentPath}/${entry.name}`;
    const bytes = await readFile(path);
    files.push({ p: path.slice(root.length + 1), o: offset, l: bytes.length });
    offset += bytes.length;
    chunks.push(bytes);
  }
  const header = Buffer.from(JSON.stringify({ version, files }));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(header.length);
  return gzipSync(Buffer.concat([size, header, ...chunks]));
}

export async function build(studio, preview, dir='dist/host') {
  for (const origin of [studio, preview]) {
    if (!URL.canParse(origin) || new URL(origin).origin !== origin ||
        !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) || studio === preview) throw fault('INVALID_ORIGIN');
  }
  await mkdir(`${dir}/vendor`, {recursive:true});
  const sdk = 'node_modules/@vivari/core/dist';
  await cp(`${sdk}/assets`, `${dir}/assets`, {recursive:true});
  await copyFile(`${sdk}/index.js`, `${dir}/sdk.js`);
  await copyFile(`${sdk}/assets/sw.js`, `${dir}/sw.js`);
  await writeFile(`${dir}/vendor/pnpm-pack.bin`, await pnpmPack());
  for (const file of ['index.html', 'host.mjs', 'runtime.mjs','__vv-bridge.html']) await copyFile(file, `${dir}/${file}`);
  await writeFile(`${dir}/config.mjs`, `export default ${JSON.stringify({ studio, preview })};`);
  await writeFile(`${dir}/_headers`, `/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  Cross-Origin-Resource-Policy: cross-origin
  Referrer-Policy: same-origin
  X-Content-Type-Options: nosniff
  Cache-Control: no-store
/sw.js
  Service-Worker-Allowed: /
`);
}

if (pathToFileURL(process.argv[1]).href === import.meta.url) {
  await build(process.env.STUDIO_ORIGIN, process.env.PREVIEW_ORIGIN);
}
