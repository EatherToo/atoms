import { mkdtemp, mkdir, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { imageFromFile } from './images.js';
import { IMAGE_LIMITS, imageFromBase64, messageImages } from '../images.js';
import { PNG_BASE64, PNG_BYTES } from '../testing-images.js';
import { createNodeHost } from './host.js';
import type { ModelAdapter } from '../contracts.js';

describe('Node image input', () => {
  it('reads actual binary files, infers MIME from bytes and bounds reads', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'flash-image-file-'));
    try {
      const path = join(directory, 'misnamed.jpg');
      await writeFile(path, PNG_BYTES);
      expect(await imageFromFile(path)).toEqual(imageFromBase64(PNG_BASE64, 'image/png'));
      await truncate(path, IMAGE_LIMITS.maxImageBytes + 1);
      await expect(imageFromFile(path)).rejects.toThrow(/large|limit|size/i);
      await expect(imageFromFile(directory)).rejects.toThrow(/file/i);
      await writeFile(path, '<svg/>');
      await expect(imageFromFile(path)).rejects.toThrow(/format|signature/i);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('lets a Node agent read a project image as native vision tool output', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'flash-image-tool-'));
    const projectRoot = join(directory, 'project');
    await mkdir(projectRoot);
    await writeFile(join(projectRoot, 'photo.png'), PNG_BYTES);
    const host = await createNodeHost({ projectRoot, stateDirectory: join(directory, 'state'), persistence: 'memory' });
    let calls = 0, seen = false;
    const model: ModelAdapter = { id: 'vision', supportsImages: true, async *stream(request) {
      if (calls++ === 0) {
        yield { type: 'tool.start', id: 'photo', name: 'read_image' };
        yield { type: 'tool.delta', id: 'photo', delta: '{"path":"photo.png"}' };
        yield { type: 'finish', reason: 'tool_calls' };
      } else {
        seen = request.messages.some(message => message.role === 'tool' && messageImages(message.content).length === 1);
        yield { type: 'finish', reason: 'stop' };
      }
    } };
    try {
      const session = await host.createSession({ model, modelId: 'vision' });
      expect((await (await session.start({ text: 'read the picture' })).result).status).toBe('completed');
      expect(seen).toBe(true);
    } finally { await host.close(); await rm(directory, { recursive: true, force: true }); }
  });
});
