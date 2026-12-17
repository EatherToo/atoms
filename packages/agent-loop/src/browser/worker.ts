import { assertJson, errorMessage, newId, SDKError } from '../contracts.js';
import type { JsonValue, Observation, RunResult, UserInput, CancelInputResult } from '../contracts.js';
import type { AgentRun, AgentSession } from '../session.js';
import type { SessionPort } from '../session/session-port.js';
import { MAX_STRUCTURED_PAYLOAD_BYTES } from '../payload-limits.js';

export interface MessageEndpoint {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  start?(): void;
}
interface RpcRequest { version: 2; id: string; method: string; payload: Record<string, JsonValue> }
interface RpcReply { version: 2; id: string; ok: boolean; value?: unknown; error?: string }

export function installWorkerHost(options: { endpoint: MessageEndpoint; factory(config: JsonValue): Promise<SessionPort> }): { close(): Promise<void> } {
  const sessions = new Map<string, SessionPort>(), runs = new Map<string, AgentRun>();
  const observers = new Map<string, AsyncIterator<Observation>>();
  const pendingObservers = new Set<string>();
  let closing: Promise<void> | undefined;
  let activeRequests = 0;
  const session = (id: JsonValue | undefined) => {
    const value = sessions.get(String(id));
    if (!value) throw new SDKError('SESSION_NOT_FOUND', 'Worker session does not exist');
    return value;
  };
  const run = (id: JsonValue | undefined) => {
    const value = runs.get(String(id));
    if (!value) throw new SDKError('RUN_NOT_FOUND', 'Worker run does not exist');
    return value;
  };
  const dispatch = async (request: RpcRequest): Promise<unknown> => {
    if (closing) throw new SDKError('HOST_CLOSED', 'Worker host is closed');
    const p = request.payload;
    switch (request.method) {
      case 'session.create': {
        const created = await options.factory(p.config ?? {});
        if (closing) { await created.close(); throw new SDKError('HOST_CLOSED', 'Worker host closed during initialization'); }
        if (sessions.has(created.sessionId)) { await created.close(); throw new SDKError('DUPLICATE_SESSION', 'Duplicate worker session'); }
        sessions.set(created.sessionId, created);
        return { sessionId: created.sessionId };
      }
      case 'session.start': {
        const started = await session(p.sessionId).start(p.input as unknown as UserInput);
        runs.set(started.id, started);
        // Bound retained handles; only evict terminal runs.
        if (runs.size > 128) void started.result.then(() => { const first = runs.keys().next().value; if (first && first !== started.id) runs.delete(first); });
        return { runId: started.id };
      }
      case 'session.snapshot': return session(p.sessionId).snapshot();
      case 'session.steer': return session(p.sessionId).steer(p.input as unknown as UserInput);
      case 'session.enqueue': return session(p.sessionId).enqueue(p.input as unknown as UserInput);
      case 'session.cancelInput': return session(p.sessionId).cancelInput(String(p.inputId), String(p.requestId ?? ""));
      case 'session.resumeQueue': await session(p.sessionId).resumeQueue(); return null;
      case 'session.waitForIdle': await session(p.sessionId).waitForIdle(); return null;
      case 'session.cancelActive': session(p.sessionId).cancelActive(); return null;
      case 'session.respond': await session(p.sessionId).respond(String(p.requestId), p.answer ?? null); return null;
      case 'session.close': await session(p.sessionId).close(); sessions.delete(String(p.sessionId)); return null;
      case 'run.result': return run(p.runId).result;
      case 'run.cancel': run(p.runId).cancel(); return null;
      case 'observe.open': {
        const stream = p.runId ? run(p.runId).events : session(p.sessionId).observe();
        const id = newId(); observers.set(id, stream[Symbol.asyncIterator]()); return id;
      }
      case 'observe.next': {
        const id = String(p.observerId), iterator = observers.get(id);
        if (!iterator) return { done: true };
        if (pendingObservers.has(id)) throw new SDKError('OBSERVER_BUSY', 'Only one observation pull may be pending');
        pendingObservers.add(id);
        try { const item = await iterator.next(); return item.done ? { done: true } : { done: false, value: item.value }; }
        finally { pendingObservers.delete(id); }
      }
      case 'observe.close': {
        const id = String(p.observerId);
        await observers.get(id)?.return?.(); observers.delete(id); return null;
      }
      default: throw new SDKError('RPC_METHOD', 'Unsupported Worker RPC method');
    }
  };
  const listener = (event: MessageEvent) => {
    const raw = event.data;
    if (!raw || raw.version !== 2 || typeof raw.id !== 'string' || typeof raw.method !== 'string' || !raw.payload || typeof raw.payload !== 'object' || Array.isArray(raw.payload)) return;
    const requestId: string = raw.id;
    const send = (reply: RpcReply) => { try { options.endpoint.postMessage(reply); } catch { /* disconnected consumer */ } };
    if (activeRequests >= 128) { send({ version: 2, id: raw.id, ok: false, error: 'Worker request limit exceeded' }); return; }
    try { assertJson(raw, MAX_STRUCTURED_PAYLOAD_BYTES); } catch (error) { send({ version: 2, id: raw.id, ok: false, error: errorMessage(error) }); return; }
    activeRequests++;
    void dispatch(raw as unknown as RpcRequest).then(
      value => send({ version: 2, id: requestId, ok: true, value }),
      error => send({ version: 2, id: requestId, ok: false, error: errorMessage(error) })
    ).finally(() => { activeRequests--; });
  };
  options.endpoint.addEventListener('message', listener); options.endpoint.start?.();
  return { close() {
    closing ??= Promise.resolve().then(async () => {
      options.endpoint.removeEventListener('message', listener);
      for (const iterator of observers.values()) await iterator.return?.();
      observers.clear();
      const results = await Promise.allSettled([...sessions.values()].map(s => s.close()));
      sessions.clear(); runs.clear();
      const errors = results.filter(r => r.status === 'rejected').map(r => (r as PromiseRejectedResult).reason);
      if (errors.length) throw new AggregateError(errors, 'Worker sessions failed to close');
    });
    return closing;
  } };
}

export interface RemoteRun { id: string; result: Promise<RunResult>; events: AsyncIterable<Observation>; cancel(): Promise<void> }
export interface RemoteSession {
  sessionId: string;
  start(input: UserInput): Promise<RemoteRun>;
  getSnapshot(): Promise<ReturnType<AgentSession['snapshot']>>;
  steer(input: UserInput): Promise<string>;
  enqueue(input: UserInput): Promise<string>;
  cancelInput(id: string, requestId: string): Promise<CancelInputResult>;
  resumeQueue(): Promise<void>;
  waitForIdle(): Promise<void>;
  cancelActive(): Promise<void>;
  respond(id: string, answer: JsonValue): Promise<void>;
  observe(): AsyncIterable<Observation>;
  close(): Promise<void>;
}
export function createWorkerClient(endpoint: MessageEndpoint) {
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  let closed = false;
  const listener = (event: MessageEvent<RpcReply>) => {
    const reply = event.data;
    if (reply?.version !== 2 || typeof reply.id !== 'string') return;
    const request = pending.get(reply.id);
    if (!request) return;
    clearTimeout(request.timer); pending.delete(reply.id);
    if (reply.ok) request.resolve(reply.value);
    else request.reject(new SDKError('WORKER_RPC', reply.error ?? 'Worker request failed'));
  };
  endpoint.addEventListener('message', listener); endpoint.start?.();
  const call = <T>(method: string, payload: Record<string, JsonValue>): Promise<T> => {
    if (closed) return Promise.reject(new SDKError('WORKER_CLOSED', 'Worker client is closed'));
    assertJson(payload, MAX_STRUCTURED_PAYLOAD_BYTES);
    if (pending.size >= 128) return Promise.reject(new SDKError('RPC_LIMIT', 'Too many pending Worker requests'));
    const id = newId();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new SDKError('RPC_TIMEOUT', 'Worker request timed out')); }, 300_000);
      pending.set(id, { resolve: v => resolve(v as T), reject, timer });
      try { endpoint.postMessage({ version: 2, id, method, payload }); }
      catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
    });
  };
  const observe = (target: Record<string, JsonValue>): AsyncIterable<Observation> => ({
    async *[Symbol.asyncIterator]() {
      const observerId = await call<string>('observe.open', target);
      try {
        while (true) {
          const item = await call<{ done: boolean; value?: Observation }>('observe.next', { observerId });
          if (item.done) return;
          if (item.value) yield item.value;
        }
      } finally { await call('observe.close', { observerId }).catch(() => {}); }
    }
  });
  return {
    async createSession(config: JsonValue): Promise<RemoteSession> {
      const { sessionId } = await call<{ sessionId: string }>('session.create', { config });
      return {
        sessionId,
        async start(input) {
          const { runId } = await call<{ runId: string }>('session.start', { sessionId, input: input as unknown as JsonValue });
          return {
            id: runId, result: call<RunResult>('run.result', { runId }),
            events: observe({ runId }), cancel: () => call<void>('run.cancel', { runId })
          };
        },
        getSnapshot: () => call('session.snapshot', { sessionId }),
        steer: input => call('session.steer', { sessionId, input: input as unknown as JsonValue }),
        enqueue: input => call('session.enqueue', { sessionId, input: input as unknown as JsonValue }),
        cancelInput: (inputId, requestId) => call('session.cancelInput', {sessionId,inputId,requestId}),
        resumeQueue: () => call('session.resumeQueue', {sessionId}),
        waitForIdle: () => call('session.waitForIdle', {sessionId}),
        cancelActive: () => call('session.cancelActive', {sessionId}),
        respond: (requestId, answer) => call('session.respond', { sessionId, requestId, answer }),
        observe: () => observe({ sessionId }),
        close: () => call('session.close', { sessionId })
      };
    },
    close() {
      if (closed) return;
      closed = true; endpoint.removeEventListener('message', listener);
      for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new SDKError('WORKER_CLOSED', 'Worker client closed')); }
      pending.clear();
    }
  };
}
