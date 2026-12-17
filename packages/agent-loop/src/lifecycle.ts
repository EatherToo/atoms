import { errorMessage, SDKError } from './contracts.js';
import type { Observation } from './contracts.js';

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); reject(new DOMException('Aborted', 'AbortError')); };
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

export function raceSignal<T>(promise: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(new DOMException('Aborted', 'AbortError')); };
    if (signal.aborted) { Promise.resolve(promise).catch(() => {}); abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(value => {
      signal.removeEventListener('abort', abort); resolve(value);
    }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

export function timedSignal(parent: AbortSignal, ms: number): { signal: AbortSignal; dispose(): void } {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new SDKError('TIMEOUT', 'Deadline exceeded')), ms);
  return { signal: AbortSignal.any([parent, timeout.signal]), dispose: () => clearTimeout(timer) };
}

export interface CleanupReport { errors: string[] }
export class RunScope {
  private controller = new AbortController();
  private finalizers: Array<() => void | Promise<void>> = [];
  private closing?: Promise<CleanupReport>;
  get signal(): AbortSignal { return this.controller.signal; }
  cancel(reason?: unknown): void { this.controller.abort(reason); }
  add(finalizer: () => void | Promise<void>): void {
    if (this.closing) throw new SDKError('SCOPE_CLOSED', 'Cannot add work to a closing scope');
    this.finalizers.push(finalizer);
  }
  close(): Promise<CleanupReport> {
    this.closing ??= Promise.resolve().then(async () => {
      this.cancel();
      const errors: string[] = [];
      for (const dispose of this.finalizers.splice(0).reverse()) {
        try { await dispose(); } catch (error) { errors.push(errorMessage(error)); }
      }
      return { errors };
    });
    return this.closing;
  }
}

interface Subscription {
  queue: Observation[];
  waits: Array<(result: IteratorResult<Observation>) => void>;
  closed: boolean;
}
export class ObservationHub {
  private subscriptions = new Set<Subscription>();
  private closed = false;
  constructor(private capacity = 256) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new SDKError('INVALID_LIMIT', 'Invalid observation capacity');
  }
  get buffered(): number { return [...this.subscriptions].reduce((n, s) => n + s.queue.length, 0); }
  get subscribers(): number { return this.subscriptions.size; }
  publish(value: Observation): void {
    if (this.closed) return;
    for (const s of this.subscriptions) {
      const event = structuredClone(value);
      const waiting = s.waits.shift();
      if (waiting) waiting({ value: event, done: false });
      else if (s.queue.length < this.capacity) s.queue.push(event);
      else s.queue = [{ type: 'resync_required' }, ...(this.capacity > 1 ? [event] : [])];
    }
  }
  observe(): AsyncIterable<Observation> {
    return {
      [Symbol.asyncIterator]: () => {
        const s: Subscription = { queue: [], waits: [], closed: this.closed };
        if (!s.closed) this.subscriptions.add(s);
        const finish = (): IteratorResult<Observation> => {
          s.closed = true; s.queue = []; this.subscriptions.delete(s);
          for (const wait of s.waits.splice(0)) wait({ value: undefined, done: true });
          return { value: undefined, done: true };
        };
        return {
          next: async () => {
            const value = s.queue.shift();
            if (value) return { value, done: false };
            if (s.closed) return { value: undefined, done: true };
            return new Promise<IteratorResult<Observation>>(resolve => s.waits.push(resolve));
          },
          return: async () => finish()
        };
      }
    };
  }
  close(): void {
    this.closed = true;
    for (const s of this.subscriptions) {
      s.closed = true;
      for (const wait of s.waits.splice(0)) wait({ value: undefined, done: true });
    }
    this.subscriptions.clear();
  }
}
