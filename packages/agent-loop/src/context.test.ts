import { describe, expect, it } from 'vitest';
import { groupMessages } from './context.js';
import { createSession, openSession } from './session.js';
import { createMemoryJournal } from './journal.js';
import { createScriptedModel, textResponse } from './testing.js';
import { imageFromBytes, messageImages, messageText } from './images.js';
import { PNG_BYTES } from './testing-images.js';

describe('compaction and complete tool groups', () => {
  it('summarizes image history using native image blocks instead of base64 text', async () => {
    const bytes = new Uint8Array(900_000); bytes.set(PNG_BYTES);
    const image = imageFromBytes(bytes);
    const model = createScriptedModel([textResponse('seen'), textResponse('next'), textResponse('Summary of the image and user constraints.')]);
    const journal = createMemoryJournal();
    const session = await createSession({ sessionId: 'visual-context', journal, model, modelId: 'vision' });
    try {
      await (await session.start({ text: 'inspect picture', images: [image] })).result;
      await (await session.start({ text: 'continue' })).result;
      await session.compact({ keepRecentGroups: 2 });
      const summary = model.requests.at(-1)!;
      expect(summary.messages.flatMap(message => messageImages(message.content))).toEqual([image]);
      expect(summary.messages.map(message => messageText(message.content)).join('')).not.toContain(image.source.type === 'base64' ? image.source.data : 'missing');
      expect(session.snapshot().messages[0]?.content).toContain('Summary of the image');
      const originalData = image.source.type === 'base64' ? image.source.data : '';
      expect((await journal.read('visual-context')).some(event => event.type === 'message.committed' && JSON.stringify(event.payload).includes(originalData))).toBe(true);
    } finally { await session.close(); }
  });
  it('keeps assistant calls and tool results together and rejects orphaned results', () => {
    const groups = groupMessages([
      { role: 'user', content: 'goal' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'read', arguments: { status: 'valid', value: {} } }] },
      { role: 'tool', toolCallId: 'a', content: 'result' },
      { role: 'assistant', content: 'done' }
    ]);
    expect(groups.map(g => g.length)).toEqual([1, 2, 1]);
    expect(() => groupMessages([{ role: 'tool', toolCallId: 'orphan', content: 'bad' }])).toThrow();
  });

  it('charges compaction and restores exactly the committed compacted context', async () => {
    const journal = createMemoryJournal();
    const session = await createSession({ sessionId: 'context', journal, modelId: 'm',
      model: createScriptedModel([textResponse('one'), textResponse('two'), textResponse('Goal: retain the CSV column order.')]) });
    await (await session.start({ text: 'keep column order' })).result;
    await (await session.start({ text: 'next' })).result;
    await session.compact({ keepRecentGroups: 2 });
    const snapshot = session.snapshot();
    expect(snapshot.messages[0]?.content).toContain('Goal: retain');
    expect(snapshot.usage.some(u => u.purpose === 'compaction')).toBe(true);
    await session.close();
    const restored = await openSession({ sessionId: 'context', journal, modelId: 'm', model: createScriptedModel([]) });
    expect(restored.snapshot().messages).toEqual(snapshot.messages);
    await restored.close();
  });
});
