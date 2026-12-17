import { DatabaseSync } from 'node:sqlite';
import { hostname } from 'node:os';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { newId, SDKError } from '../contracts.js';
import { validateCommand } from '../journal.js';
import type { CommitReceipt, JournalEvent, JournalStore } from '../journal.js';

export function createSQLiteJournal(path: string): JournalStore & { dispose(): void } {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, epoch INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL DEFAULT 0, owner TEXT, pid INTEGER, host TEXT);
    CREATE TABLE IF NOT EXISTS events(session TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(session,seq));
    CREATE TABLE IF NOT EXISTS commands(session TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(session,id));
  `);
  let disposed = false;
  const transaction = <T>(operation: () => T): T => {
    if (disposed) throw new SDKError('STORE_CLOSED', 'SQLite store is closed');
    db.exec('BEGIN IMMEDIATE');
    try { const result = operation(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const writers = new Set<() => void>();
  return {
    async read(id) {
      if (disposed) throw new SDKError('STORE_CLOSED', 'SQLite store is closed');
      return db.prepare('SELECT body FROM events WHERE session=? ORDER BY seq').all(id).map(row => JSON.parse(String(row.body)) as JournalEvent);
    },
    async openWriter(id) {
      if (!id) throw new SDKError('INVALID_SESSION', 'Missing session ID');
      const token = newId();
      const epoch = transaction(() => {
        db.prepare('INSERT OR IGNORE INTO sessions(id) VALUES(?)').run(id);
        const row = db.prepare('SELECT * FROM sessions WHERE id=?').get(id)!;
        if (row.owner) {
          let alive = true;
          if (row.host === hostname() && typeof row.pid === 'number') {
            try { process.kill(row.pid, 0); }
            catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') alive = false; }
          }
          if (alive) throw new SDKError('OWNERSHIP_BUSY', 'Session is owned by a live or unconfirmed writer');
        }
        const next = Number(row.epoch) + 1;
        db.prepare('UPDATE sessions SET epoch=?,owner=?,pid=?,host=? WHERE id=?').run(next, token, process.pid, hostname(), id);
        return next;
      });
      let closed = false;
      const assertOwner = () => {
        if (closed || disposed) throw new SDKError('OWNERSHIP_LOST', 'Writer is closed');
        const row = db.prepare('SELECT owner,epoch,seq FROM sessions WHERE id=?').get(id)!;
        if (row.owner !== token || row.epoch !== epoch) throw new SDKError('OWNERSHIP_LOST', 'Writer no longer owns session');
        return row;
      };
      const close = () => {
        if (closed) return;
        if (!disposed) db.prepare('UPDATE sessions SET owner=NULL,pid=NULL,host=NULL WHERE id=? AND owner=?').run(id, token);
        closed = true; writers.delete(close);
      };
      writers.add(close);
      return {
        epoch,
        async commit(command) {
          const fingerprint = validateCommand(command);
          return transaction(() => {
            const row = assertOwner();
            const previous = db.prepare('SELECT fingerprint,receipt FROM commands WHERE session=? AND id=?').get(id, command.commandId);
            if (previous) {
              if (previous.fingerprint !== fingerprint) throw new SDKError('COMMAND_CONFLICT', 'Command ID reused with different content');
              return JSON.parse(String(previous.receipt)) as CommitReceipt;
            }
            const sequence = Number(row.seq);
            if (sequence !== command.expectedSequence) throw new SDKError('SEQUENCE_CONFLICT', 'Journal sequence changed');
            const events = command.events.map((event, index) => ({ ...structuredClone(event), sessionId: id, sequence: sequence + index + 1, timestamp: Date.now() }));
            const insert = db.prepare('INSERT INTO events(session,seq,body) VALUES(?,?,?)');
            for (const event of events) insert.run(id, event.sequence, JSON.stringify(event));
            const receipt = { lastSequence: sequence + events.length, events };
            db.prepare('UPDATE sessions SET seq=? WHERE id=?').run(receipt.lastSequence, id);
            db.prepare('INSERT INTO commands VALUES(?,?,?,?)').run(id, command.commandId, fingerprint, JSON.stringify(receipt));
            return receipt;
          });
        },
        async flush() { assertOwner(); },
        async close() { close(); }
      };
    },
    dispose() {
      if (disposed) return;
      for (const close of [...writers]) close();
      db.close(); disposed = true;
    }
  };
}
