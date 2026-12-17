import { describe, expect, it } from 'vitest';
import { createMemorySkillSource, parseSkill, SkillManager } from './skills.js';
import { createSession, openSession } from './session.js';
import { createMemoryJournal } from './journal.js';
import type { ModelAdapter } from './contracts.js';

const instructions = (body = 'Keep column order.') => `---\nname: csv\ndescription: Process CSV files\nallowed-tools: run_shell\n---\n${body}`;
const packageFiles = () => ({ 'SKILL.md': instructions(), 'references/rules.md': 'Do not drop empty cells.', 'scripts/check.mjs': 'export default 42;' });

describe('skills', () => {
  it('validates metadata and rejects executable YAML, duplicate keys and oversized instructions', () => {
    expect(parseSkill(instructions()).metadata.name).toBe('csv');
    expect(() => parseSkill('---\nname: A Bad Name\ndescription: x\n---\nbody')).toThrow();
    expect(() => parseSkill('---\nname: csv\nname: other\ndescription: x\n---\nb')).toThrow();
    expect(() => parseSkill('---\nname: csv\ndescription: !!js/function x\n---\nb')).toThrow();
    expect(() => parseSkill(instructions('x'.repeat(70_000)))).toThrow();
  });

  it('progressively loads content, freezes package versions and bounds relative resources', async () => {
    const source = createMemorySkillSource('local', { csv: packageFiles() });
    const manager = new SkillManager([source]);
    const before = await manager.prepareStep(new AbortController().signal);
    expect(before.messages?.map(m => m.content).join('')).not.toContain('Keep column order.');
    const snapshot = await manager.load('local/csv');
    source.set('csv', { ...packageFiles(), 'references/rules.md': 'CHANGED' });
    expect(await manager.readResource(snapshot.snapshotId, 'references/rules.md')).toBe('Do not drop empty cells.');
    expect((await manager.load('local/csv')).contentHash).toBe(snapshot.contentHash);
    for (const path of ['../outside', '/etc/passwd', 'C:\\secret', 'references/../../secret']) {
      await expect(manager.readResource(snapshot.snapshotId, path)).rejects.toThrow();
    }
    expect((await manager.prepareStep(new AbortController().signal)).messages?.map(m => m.content).join('')).toContain('Keep column order.');
  });

  it('never turns allowed-tools into permissions and uses only a declared script executor', async () => {
    const source = createMemorySkillSource('local', { csv: packageFiles() });
    const manager = new SkillManager([source]);
    const snapshot = await manager.load('local/csv');
    await expect(manager.runScript(snapshot.snapshotId, 'scripts/check.mjs', [], {
      invocationId: 'i', runId: 'r', signal: new AbortController().signal, emitProgress() {}
    })).rejects.toThrow(/executor|unsupported/i);
    expect((await manager.prepareStep(new AbortController().signal)).tools?.some(t => t.name === 'run_shell')).toBe(false);
  });

  it('restores the original skill snapshot after source edits', async () => {
    const source = createMemorySkillSource('local', { csv: packageFiles() });
    const journal = createMemoryJournal();
    const model: ModelAdapter = { id: 'test', async *stream() { yield { type: 'finish', reason: 'stop' }; } };
    const manager = new SkillManager([source]);
    const session = await createSession({ sessionId: 's', model, modelId: 'm', journal, extensions: [manager] });
    const snapshot = await manager.load('local/csv');
    await session.close();
    source.set('csv', { 'SKILL.md': instructions('NEW BODY') });
    const restored = new SkillManager([source]);
    const reopened = await openSession({ sessionId: 's', model, modelId: 'm', journal, extensions: [restored] });
    const prepared = await restored.prepareStep(new AbortController().signal);
    expect(prepared.messages?.map(m => m.content).join('')).toContain('Keep column order.');
    expect(await restored.readResource(snapshot.snapshotId, 'scripts/check.mjs')).toContain('42');
    await reopened.close();
  });
});
