import { describe, expect, it } from 'vitest';
import { createSession, openSession } from './session.js';
import { createMemoryJournal } from './journal.js';
import { imageFromBase64, imageFromBytes, imageFromUrl } from './images.js';
import { PNG_BASE64, PNG_BYTES } from './testing-images.js';
import type { ModelAdapter, ModelRequest } from './contracts.js';

function recordingModel(requests: ModelRequest[]): ModelAdapter {
  return { id: 'vision-test', async *stream(request) { requests.push(structuredClone(request)); yield { type: 'text', delta: 'seen' }; yield { type: 'finish', reason: 'stop' }; } };
}

describe('image input lifecycle', () => {
  it('persists ordered image messages and replays them after reopening a session', async () => {
    const journal = createMemoryJournal(), requests: ModelRequest[] = [];
    const image = imageFromBase64(PNG_BASE64, 'image/png');
    const content = [{ type: 'text' as const, text: 'before' }, image, { type: 'text' as const, text: 'after' }];
    const session = await createSession({ sessionId: 'images', journal, model: recordingModel(requests), modelId: 'vision' });
    try {
      expect((await (await session.start({ content })).result).status).toBe('completed');
      expect(requests[0]!.messages[0]!.content).toEqual(content);
    } finally { await session.close(); }
    const restored = await openSession({ sessionId: 'images', journal, model: recordingModel(requests), modelId: 'vision' });
    try {
      await (await restored.start({ text: 'compare again' })).result;
      expect(requests[1]!.messages[0]!.content).toEqual(content);
      expect(restored.snapshot().messages[0]!.content).toEqual(content);
    } finally { await restored.close(); }
  });

  it('accepts image-only input and rejects invalid input before committing run state', async () => {
    const requests: ModelRequest[] = [];
    const session = await createSession({ model: recordingModel(requests), modelId: 'vision' });
    try {
      const sequence = session.snapshot().lastSequence;
      await expect(session.start({ images: [{ type: 'image', source: { type: 'base64', mediaType: 'image/png', data: 'INVALID' } }] } as never)).rejects.toThrow();
      expect(session.snapshot().lastSequence).toBe(sequence);
      expect(requests).toHaveLength(0);
      await (await session.start({ images: [imageFromUrl('https://images.example/a.png')] })).result;
      expect(requests[0]!.messages[0]!.content).toEqual([imageFromUrl('https://images.example/a.png')]);
    } finally { await session.close(); }
  });

  it('carries images through steering and queued input without converting them to text', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const requests: ModelRequest[] = [];
    const model: ModelAdapter = { id: 'vision-test', async *stream(request) {
      requests.push(structuredClone(request));
      if (requests.length === 1) await gate;
      yield { type: 'finish', reason: 'stop' };
    } };
    const session = await createSession({ model, modelId: 'vision' });
    const first = imageFromUrl('https://images.example/steering.png');
    const second = imageFromUrl('https://images.example/queued.png');
    try {
      const run = await session.start({ text: 'initial task' });
      await session.steer({ text: 'also see this', images: [first] });
      await session.enqueue({ images: [second] });
      release();
      await run.result;
      await session.waitForIdle();
      expect(requests).toHaveLength(3);
      expect(requests[1]!.messages.some(message => JSON.stringify(message.content).includes('steering.png'))).toBe(true);
      expect(requests[2]!.messages.some(message => JSON.stringify(message.content).includes('queued.png'))).toBe(true);
    } finally { release(); await session.close(); }
  });

  it('supports normal binary images whose base64 exceeds the former 1 MiB text limit', async () => {
    const bytes = new Uint8Array(900_000);
    bytes.set(PNG_BYTES);
    const image = imageFromBytes(bytes);
    const requests: ModelRequest[] = [];
    const session = await createSession({ model: recordingModel(requests), modelId: 'vision' });
    try {
      const run = await session.start({ text: 'inspect', images: [image], clientRequestId: 'large-picture' });
      expect((await run.result).status).toBe('completed');
      expect((await session.start({ text: 'inspect', images: [image], clientRequestId: 'large-picture' })).id).toBe(run.id);
      expect(requests).toHaveLength(1);
      expect(JSON.stringify(requests[0]!.messages)).toContain(image.source.type === 'base64' ? image.source.data : 'missing');
    } finally { await session.close(); }
  });
});
