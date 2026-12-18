import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { build } from './build.mjs';

test('rejects a preview site sharing the Studio origin', async () => {
  await assert.rejects(build('http://localhost:5173','http://localhost:5173'), {code:'INVALID_ORIGIN'});
});

test('builds a self-hosted SDK and a decodable offline pnpm delivery', async () => {
  await build('http://localhost:5173', 'http://localhost:5191', 'dist/test');
  const sw = await readFile('dist/test/sw.js');
  assert.deepEqual(sw, await readFile('node_modules/@vivari/core/dist/assets/sw.js'));
  const raw = gunzipSync(await readFile('dist/test/vendor/pnpm-pack.bin'));
  const offset = raw.readUInt32LE(0)+4;
  const header = JSON.parse(raw.subarray(4, offset).toString());
  assert.equal(header.version,'10.26.0');
  const cli = header.files.find(f=>f.p==='bin/pnpm.cjs');
  assert.deepEqual(raw.subarray(offset+cli.o, offset+cli.o+cli.l), await readFile('node_modules/pnpm/bin/pnpm.cjs'));
});
