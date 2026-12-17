import { assertJson, SDKError } from './contracts.js';
import type { JsonValue, Message, RunResult, UsageRecord } from './contracts.js';
import { MAX_STRUCTURED_PAYLOAD_BYTES } from './payload-limits.js';

export interface PendingEvent { type: string; runId?: string | undefined; payload: JsonValue }
export interface JournalEvent extends PendingEvent { sequence: number; timestamp?: number; sessionId?: string }
export interface CommitCommand { commandId: string; expectedSequence: number; events: PendingEvent[] }
export interface CommitReceipt { lastSequence: number; events: JournalEvent[] }
export interface JournalWriter {
  readonly epoch: number;
  commit(command: CommitCommand): Promise<CommitReceipt>;
  flush(): Promise<void>;
  close(): Promise<void>;
}
export interface JournalStore {
  openWriter(sessionId: string): Promise<JournalWriter>;
  read(sessionId: string): Promise<JournalEvent[]>;
}
export function validateCommand(command: CommitCommand): string {
  if (!command.commandId || !Number.isSafeInteger(command.expectedSequence) || command.expectedSequence < 0) throw new SDKError('INVALID_COMMAND', 'Invalid commit command');
  assertJson(command, MAX_STRUCTURED_PAYLOAD_BYTES);
  for (const event of command.events) if (!event.type) throw new SDKError('INVALID_EVENT', 'Missing event type');
  return JSON.stringify(command);
}
interface MemorySession {
  epoch: number; owner: boolean; events: JournalEvent[];
  commands: Map<string, { fingerprint: string; receipt: CommitReceipt }>;
}
export function createMemoryJournal(): JournalStore {
  const sessions = new Map<string, MemorySession>();
  return {
    async read(id) { return structuredClone(sessions.get(id)?.events ?? []); },
    async openWriter(id) {
      if (!id) throw new SDKError('INVALID_SESSION', 'Missing session ID');
      let state = sessions.get(id);
      if (!state) {
        state = { epoch: 0, owner: false, events: [], commands: new Map() };
        sessions.set(id, state);
      }
      if (state.owner) throw new SDKError('OWNERSHIP_BUSY', 'Session already has a writer');
      state.owner = true;
      const session = state;
      const epoch = ++state.epoch;
      let closed = false;
      const assertOwner = () => {
        if (closed || session.epoch !== epoch || !session.owner) throw new SDKError('OWNERSHIP_LOST', 'Writer no longer owns session');
      };
      return {
        epoch,
        async commit(command) {
          assertOwner();
          const fingerprint = validateCommand(command);
          const previous = session.commands.get(command.commandId);
          if (previous) {
            if (previous.fingerprint !== fingerprint) throw new SDKError('COMMAND_CONFLICT', 'Command ID reused with different content');
            return structuredClone(previous.receipt);
          }
          if (command.expectedSequence !== session.events.length) throw new SDKError('SEQUENCE_CONFLICT', 'Journal sequence changed');
          const events = command.events.map((event, index) => ({
            ...structuredClone(event), sequence: session.events.length + index + 1, timestamp: Date.now(), sessionId: id
          }));
          const receipt = { lastSequence: session.events.length + events.length, events };
          session.events.push(...events);
          session.commands.set(command.commandId, { fingerprint, receipt: structuredClone(receipt) });
          return structuredClone(receipt);
        },
        async flush() { assertOwner(); },
        async close() { if (!closed) { closed = true; if (session.epoch === epoch) session.owner = false; } }
      };
    }
  };
}

export interface SessionProjection {
  lastSequence: number;
  contextRevision: number;
  messages: Message[];
  usage: UsageRecord[];
  interruptedRuns: string[];
  unresolvedInvocations: string[];
  lastResult?: RunResult;
}
export function eventObject(value: JsonValue): Record<string, JsonValue> {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new SDKError('INVALID_EVENT', 'Expected event object');
  return value;
}
export function projectSession(events: readonly JournalEvent[]): SessionProjection {
  const result: SessionProjection = { lastSequence: 0, contextRevision: 0, messages: [], usage: [], interruptedRuns: [], unresolvedInvocations: [] };
  const activeRuns = new Set<string>();
  const invocations = new Map<string, string>();
  const usageByAttempt = new Map<string, UsageRecord>();
  for (const event of events) {
    if (event.sequence !== result.lastSequence + 1) throw new SDKError('CORRUPT_JOURNAL', 'Journal sequence is not contiguous');
    result.lastSequence = event.sequence;
    const payload = eventObject(event.payload);
    if (event.type === 'run.started' && event.runId) activeRuns.add(event.runId);
    if (event.type === 'run.settled' && event.runId) {
      activeRuns.delete(event.runId);
      if (payload.result) result.lastResult = structuredClone(payload.result) as unknown as RunResult;
    }
    if (event.type === 'message.committed') { result.messages.push(structuredClone(payload.message) as unknown as Message); result.contextRevision++; }
    if (event.type === 'attempt.started' && typeof payload.attemptId === 'string' && !usageByAttempt.has(payload.attemptId)) {
      usageByAttempt.set(payload.attemptId, {
        attemptId: payload.attemptId,
        purpose: payload.purpose === 'compaction' || payload.purpose === 'auxiliary' ? payload.purpose : 'main',
        provider: typeof payload.provider === 'string' ? payload.provider : 'unknown',
        model: typeof payload.model === 'string' ? payload.model : 'unknown',
        completeness: 'unknown'
      });
    }
    if (event.type === 'attempt.settled' && payload.usage) {
      const usage = structuredClone(payload.usage) as unknown as UsageRecord;
      if (typeof usage.attemptId !== 'string') throw new SDKError('CORRUPT_JOURNAL', 'Usage settlement is missing its attempt ID');
      usageByAttempt.set(usage.attemptId, usage);
    }
    if (event.type === 'tool.started') invocations.set(String(payload.invocationId), 'running');
    if (event.type === 'tool.settled') invocations.set(String(payload.invocationId), String(payload.outcome));
    if ((event.type === 'context.compacted' || event.type === 'context.repaired') && Array.isArray(payload.messages)) {
      result.messages = structuredClone(payload.messages) as unknown as Message[]; result.contextRevision++;
    }
  }
  result.interruptedRuns = [...activeRuns];
  result.usage = [...usageByAttempt.values()];
  result.unresolvedInvocations = [...invocations].filter(([, state]) => state === 'running' || state === 'unknown').map(([id]) => id);
  return result;
}
