import { assertJson, newId, SDKError } from '../contracts.js';
import { validateCommand } from '../journal.js';
import type { CommitReceipt, JournalEvent, JournalStore } from '../journal.js';
import { hashText, parseSkill, safeSkillPath, snapshotSkill } from '../skills.js';
import type { SkillSource } from '../skills.js';
import type { ChangeCommand, ChangeReceipt, FileSnapshot, Workspace } from '../workspace.js';

export interface OwnershipProvider { acquire(name: string): Promise<() => Promise<void>> }
/** For deterministic tests or an explicitly single-process memory host, not cross-tab safety. */
export function createMemoryOwnership(): OwnershipProvider {
  const owned = new Set<string>();
  return { async acquire(name) {
    if (owned.has(name)) throw new SDKError('OWNERSHIP_BUSY', 'Session already has a writer');
    owned.add(name);
    return async () => { owned.delete(name); };
  } };
}
export function createWebLockOwnership(locks: LockManager | undefined = globalThis.navigator?.locks): OwnershipProvider {
  return { async acquire(name) {
    if (!locks) throw new SDKError('UNSUPPORTED_OWNERSHIP', 'Web Locks are required for persistent browser sessions');
    let release!: () => void;
    let resolve!: (release: () => Promise<void>) => void;
    let reject!: (error: unknown) => void;
    const acquired = new Promise<() => Promise<void>>((res, rej) => { resolve = res; reject = rej; });
    const held = new Promise<void>(res => { release = res; });
    const request = locks.request(name, { mode: 'exclusive', ifAvailable: true }, async lock => {
      if (!lock) { reject(new SDKError('OWNERSHIP_BUSY', 'Session is open in another tab')); return; }
      resolve(async () => { release(); await request; });
      await held;
    });
    void request.catch(reject);
    return acquired;
  } };
}
const stores = ['journalSessions', 'journalEvents', 'journalCommands', 'workspaces', 'skills'] as const;
export async function openAgentDatabase(name: string): Promise<IDBDatabase> {
  if (!globalThis.indexedDB) throw new SDKError('UNSUPPORTED_STORAGE', 'IndexedDB is unavailable');
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => { for (const name of stores) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
    request.onblocked = () => reject(new SDKError('DATABASE_BLOCKED', 'Close older tabs before upgrading the database'));
  });
}
export function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
}
export async function idbTransaction<T>(db: IDBDatabase, names: string[], mode: IDBTransactionMode, operation: (tx: IDBTransaction) => Promise<T>): Promise<T> {
  const tx = db.transaction(names, mode);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new SDKError('TRANSACTION_ABORTED', 'IndexedDB transaction aborted'));
    tx.onerror = () => {}; // The transaction abort is the authoritative failure.
  });
  try { const result = await operation(tx); await done; return result; }
  catch (error) { try { tx.abort(); } catch { /* already settled */ } await done.catch(() => {}); throw error; }
}
interface SessionRow { id: string; epoch: number; owner: string; sequence: number }
/** Explicit maintenance operation. It never steals a live session writer lock. */
export async function deleteIndexedDBSession(options: {databaseName:string;sessionId:string;ownership?:OwnershipProvider}):Promise<void> {
  if(!options.sessionId || options.sessionId.length>200)throw new SDKError('INVALID_SESSION','Invalid session ID');
  const ownership=options.ownership ?? createWebLockOwnership();
  const release=await ownership.acquire(`flash-agent:${options.databaseName}:${options.sessionId}`);
  let db:IDBDatabase|undefined;
  try {
    db=await openAgentDatabase(options.databaseName);
    await idbTransaction(db,['journalSessions','journalEvents','journalCommands'],'readwrite',async tx=>{
      await idbRequest(tx.objectStore('journalEvents').delete(IDBKeyRange.bound([options.sessionId,0],[options.sessionId,Number.MAX_SAFE_INTEGER])));
      await idbRequest(tx.objectStore('journalCommands').delete(IDBKeyRange.bound([options.sessionId,''],[options.sessionId,'\uffff'])));
      await idbRequest(tx.objectStore('journalSessions').delete(options.sessionId));
    });
  }finally{db?.close();await release();}
}
export async function createIndexedDBJournal(options: { databaseName: string; ownership?: OwnershipProvider }): Promise<JournalStore & { dispose(): Promise<void> }> {
  const db = await openAgentDatabase(options.databaseName);
  const ownership = options.ownership ?? createWebLockOwnership();
  const writers = new Set<() => Promise<void>>();
  let disposed = false;
  return {
    async read(id) {
      if (disposed) throw new SDKError('STORE_CLOSED', 'IndexedDB journal is closed');
      return idbTransaction(db, ['journalEvents'], 'readonly', async tx =>
        idbRequest<JournalEvent[]>(tx.objectStore('journalEvents').getAll(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]))));
    },
    async openWriter(id) {
      if (disposed) throw new SDKError('STORE_CLOSED', 'IndexedDB journal is closed');
      const release = await ownership.acquire(`flash-agent:${options.databaseName}:${id}`);
      const token = newId();
      let epoch: number;
      try {
        epoch = await idbTransaction(db, ['journalSessions'], 'readwrite', async tx => {
          const store = tx.objectStore('journalSessions');
          const old = await idbRequest<SessionRow | undefined>(store.get(id));
          const row = { id, epoch: (old?.epoch ?? 0) + 1, owner: token, sequence: old?.sequence ?? 0 };
          await idbRequest(store.put(row, id)); return row.epoch;
        });
      } catch (error) { await release(); throw error; }
      let closed = false;
      const close = async () => {
        if (closed) return;
        closed = true;
        try {
          if (!disposed) await idbTransaction(db, ['journalSessions'], 'readwrite', async tx => {
            const store = tx.objectStore('journalSessions');
            const row = await idbRequest<SessionRow>(store.get(id));
            if (row.owner === token) await idbRequest(store.put({ ...row, owner: '' }, id));
          });
        } finally { writers.delete(close); await release(); }
      };
      writers.add(close);
      return {
        epoch,
        async commit(command) {
          if (closed || disposed) throw new SDKError('OWNERSHIP_LOST', 'Writer is closed');
          const fingerprint = validateCommand(command);
          return idbTransaction(db, ['journalSessions', 'journalEvents', 'journalCommands'], 'readwrite', async tx => {
            const sessions = tx.objectStore('journalSessions'), commands = tx.objectStore('journalCommands');
            const row = await idbRequest<SessionRow>(sessions.get(id));
            if (row.owner !== token || row.epoch !== epoch) throw new SDKError('OWNERSHIP_LOST', 'Writer ownership changed');
            const previous = await idbRequest<{ fingerprint: string; receipt: CommitReceipt } | undefined>(commands.get([id, command.commandId]));
            if (previous) {
              if (previous.fingerprint !== fingerprint) throw new SDKError('COMMAND_CONFLICT', 'Command ID reused with different content');
              return previous.receipt;
            }
            if (command.expectedSequence !== row.sequence) throw new SDKError('SEQUENCE_CONFLICT', 'Journal sequence changed');
            const events = command.events.map((event, index) => ({ ...event, sessionId: id, sequence: row.sequence + index + 1, timestamp: Date.now() }));
            for (const event of events) await idbRequest(tx.objectStore('journalEvents').add(event, [id, event.sequence]));
            const receipt = { lastSequence: row.sequence + events.length, events };
            await idbRequest(sessions.put({ ...row, sequence: receipt.lastSequence }, id));
            await idbRequest(commands.add({ fingerprint, receipt }, [id, command.commandId]));
            return receipt;
          });
        },
        async flush() { if (closed || disposed) throw new SDKError('OWNERSHIP_LOST', 'Writer is closed'); },
        close
      };
    },
    async dispose() {
      if (disposed) return;
      const results = await Promise.allSettled([...writers].map(close => close()));
      disposed = true; db.close();
      const errors = results.filter(r => r.status === 'rejected').map(r => (r as PromiseRejectedResult).reason);
      if (errors.length) throw new AggregateError(errors, 'IndexedDB writer cleanup failed');
    }
  };
}
interface WorkspaceRow { revision: string; files: Record<string, string>; operations: Array<{ fingerprint: string; receipt: ChangeReceipt }> }
export async function createIndexedDBWorkspace(options: { databaseName: string; workspaceId: string }): Promise<Workspace & { dispose(): void }> {
  const db = await openAgentDatabase(options.databaseName);
  const empty: WorkspaceRow = { revision: await hashText('{}'), files: {}, operations: [] };
  const read = () => idbTransaction(db, ['workspaces'], 'readonly', async tx =>
    (await idbRequest<WorkspaceRow | undefined>(tx.objectStore('workspaces').get(options.workspaceId))) ?? structuredClone(empty));
  return {
    async listFiles() { const row = await read(); return { revision: row.revision, files: Object.keys(row.files).sort() }; },
    async readFiles(paths) {
      if (paths.length > 20) throw new SDKError('FILE_LIMIT', 'Too many files');
      const row = await read();
      return Promise.all(paths.map(async path => {
        safeSkillPath(path);
        const content = row.files[path];
        if (content === undefined) throw new SDKError('FILE_NOT_FOUND', `Unknown file: ${path}`);
        return { path, content, hash: await hashText(content) } satisfies FileSnapshot;
      }));
    },
    async findOperation(id) { return (await read()).operations.find(o => o.receipt.operationId === id)?.receipt; },
    async applyChanges(command) {
      assertJson(command);
      if (!command.operationId || !command.files.length || command.files.length > 20 || new Set(command.files.map(f => f.path)).size !== command.files.length) throw new SDKError('INVALID_WRITE', 'Invalid file batch');
      const fingerprint = await hashText(JSON.stringify(command));
      const base = await read();
      const previous = base.operations.find(o => o.receipt.operationId === command.operationId);
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new SDKError('OPERATION_CONFLICT', 'Operation ID parameters changed');
        return { ...previous.receipt, duplicate: true };
      }
      if (base.revision !== command.expectedRevision) throw new SDKError('REVISION_CONFLICT', 'Workspace revision changed');
      const files = { ...base.files };
      for (const file of command.files) {
        safeSkillPath(file.path);
        if (new TextEncoder().encode(file.content).length > 262_144) throw new SDKError('FILE_LIMIT', 'File exceeds 256 KiB');
        files[file.path] = file.content;
      }
      assertJson(files, 5 * 1024 * 1024);
      const revision = await hashText(JSON.stringify(Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)))));
      const receipt: ChangeReceipt = { operationId: command.operationId, revision, duplicate: false, outcome: 'succeeded', written: command.files.map(f => f.path) };
      return idbTransaction(db, ['workspaces'], 'readwrite', async tx => {
        const store = tx.objectStore('workspaces');
        const current = await idbRequest<WorkspaceRow | undefined>(store.get(options.workspaceId)) ?? empty;
        const duplicate = current.operations.find(o => o.receipt.operationId === command.operationId);
        if (duplicate) {
          if (duplicate.fingerprint !== fingerprint) throw new SDKError('OPERATION_CONFLICT', 'Operation ID parameters changed');
          return { ...duplicate.receipt, duplicate: true };
        }
        if (current.revision !== base.revision) throw new SDKError('REVISION_CONFLICT', 'Concurrent workspace edit');
        await idbRequest(store.put({ revision, files, operations: [...current.operations, { fingerprint, receipt }] }, options.workspaceId));
        return receipt;
      });
    },
    dispose() { db.close(); }
  };
}
export async function createIndexedDBSkillSource(options: { databaseName: string; sourceId: string }): Promise<SkillSource & { importPackage(name: string, files: Record<string, string>): Promise<void>; dispose(): void }> {
  const db = await openAgentDatabase(options.databaseName);
  return {
    id: options.sourceId,
    async importPackage(name, files) {
      const snapshot = await snapshotSkill(`${options.sourceId}/${name}`, files);
      await idbTransaction(db, ['skills'], 'readwrite', async tx => { await idbRequest(tx.objectStore('skills').put(snapshot.files, [options.sourceId, name])); });
    },
    async discover(signal) {
      signal?.throwIfAborted();
      return idbTransaction(db, ['skills'], 'readonly', async tx => {
        const store = tx.objectStore('skills');
        const keys = await idbRequest(store.getAllKeys(IDBKeyRange.bound([options.sourceId, ''], [options.sourceId, '\uffff'])));
        const result = [];
        for (const key of keys) {
          const files = await idbRequest<Record<string, string>>(store.get(key));
          const { metadata } = parseSkill(files['SKILL.md'] ?? '');
          result.push({ id: `${options.sourceId}/${(key as string[])[1]}`, sourceId: options.sourceId, name: metadata.name, description: metadata.description });
        }
        return result;
      });
    },
    async snapshot(id, signal) {
      signal?.throwIfAborted();
      if (!id.startsWith(`${options.sourceId}/`)) throw new SDKError('SKILL_NOT_FOUND', 'Unknown skill source');
      const name = id.slice(options.sourceId.length + 1); safeSkillPath(name);
      const files = await idbTransaction(db, ['skills'], 'readonly', async tx => idbRequest<Record<string, string> | undefined>(tx.objectStore('skills').get([options.sourceId, name])));
      if (!files) throw new SDKError('SKILL_NOT_FOUND', 'Skill package not found');
      return snapshotSkill(id, files);
    },
    dispose() { db.close(); }
  };
}
