import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createIndexedDBJournal, createMemoryOwnership, createIndexedDBWorkspace, createIndexedDBSkillSource } from './storage.js';
import * as browserStorage from './storage.js';

describe('browser persistence', () => {
  it('deletes one closed journal with ownership checks and leaves other sessions intact',async()=>{
    const databaseName=crypto.randomUUID(),ownership=createMemoryOwnership();
    const store=await createIndexedDBJournal({databaseName,ownership});
    const writer=await store.openWriter('remove');
    await writer.commit({commandId:'c',expectedSequence:0,events:[{type:'session.created',payload:{}}]});
    const other=await store.openWriter('keep');
    await other.commit({commandId:'c',expectedSequence:0,events:[{type:'session.created',payload:{}}]});await other.close();
    try{
      await expect(browserStorage.deleteIndexedDBSession({databaseName,sessionId:'remove',ownership})).rejects.toThrow();
      await writer.close();
      await browserStorage.deleteIndexedDBSession({databaseName,sessionId:'remove',ownership});
      await browserStorage.deleteIndexedDBSession({databaseName,sessionId:'remove',ownership});
      expect(await store.read('remove')).toEqual([]);
      expect(await store.read('keep')).toHaveLength(1);
    }finally{await writer.close();await store.dispose();}
  });
  it('commits atomically and fences a second writer across store instances', async () => {
    const databaseName = crypto.randomUUID();
    const ownership = createMemoryOwnership();
    const a = await createIndexedDBJournal({ databaseName, ownership });
    const b = await createIndexedDBJournal({ databaseName, ownership });
    try {
      const writer = await a.openWriter('s');
      await expect(b.openWriter('s')).rejects.toThrow();
      const command = { commandId: 'c', expectedSequence: 0, events: [{ type: 'run.started', runId: 'r', payload: {} }] };
      const receipt = await writer.commit(command);
      expect(await writer.commit(command)).toEqual(receipt);
      await expect(writer.commit({ ...command, events: [] })).rejects.toThrow();
      await writer.close();
      const replacement = await b.openWriter('s');
      expect(replacement.epoch).toBeGreaterThan(writer.epoch);
      expect(await b.read('s')).toEqual(receipt.events);
      await expect(writer.commit({ ...command, commandId: 'late' })).rejects.toThrow();
      await replacement.close();
    } finally { await a.dispose(); await b.dispose(); }
  });

  it('persists virtual files and operation receipts with revision conflict checks', async () => {
    const databaseName = crypto.randomUUID();
    const a = await createIndexedDBWorkspace({ databaseName, workspaceId: 'project' });
    const initial = await a.listFiles();
    const command = { operationId: 'write', expectedRevision: initial.revision, files: [{ path: 'main.js', content: 'hello' }] };
    const receipt = await a.applyChanges(command);
    const b = await createIndexedDBWorkspace({ databaseName, workspaceId: 'project' });
    try {
      expect((await b.readFiles(['main.js']))[0]!.content).toBe('hello');
      expect(await b.applyChanges(command)).toMatchObject({ revision: receipt.revision, duplicate: true });
      await expect(b.applyChanges({ ...command, operationId: 'new' })).rejects.toThrow(/revision/i);
      await expect(b.applyChanges({ operationId: 'escape', expectedRevision: receipt.revision, files: [{ path: '../secret', content: 'x' }] })).rejects.toThrow();
    } finally { a.dispose(); b.dispose(); }
  });

  it('imports and persists a skill package without executing any code', async () => {
    const databaseName = crypto.randomUUID();
    const source = await createIndexedDBSkillSource({ databaseName, sourceId: 'imported' });
    await source.importPackage('csv', { 'SKILL.md': '---\nname: csv\ndescription: CSV tools\n---\nKeep columns.' });
    const second = await createIndexedDBSkillSource({ databaseName, sourceId: 'imported' });
    try {
      expect((await second.discover())[0]?.id).toBe('imported/csv');
      expect((await second.snapshot('imported/csv')).instructions).toBe('Keep columns.');
      await expect(second.importPackage('bad', { '../escape': 'x', 'SKILL.md': 'x' })).rejects.toThrow();
    } finally { source.dispose(); second.dispose(); }
  });
});
