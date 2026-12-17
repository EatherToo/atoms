import { describe, expect, it } from 'vitest';
import { ObservationHub, RunScope, sleep } from './lifecycle.js';

describe('owned lifecycle', () => {
  it('closes once, in reverse order, without skipping cleanup failures', async () => {
    const scope = new RunScope();
    const order: number[] = [];
    scope.add(() => { order.push(1); });
    scope.add(() => { order.push(2); throw new Error('cleanup'); });
    scope.add(() => { order.push(3); });
    const [a, b] = await Promise.all([scope.close(), scope.close()]);
    expect(a).toBe(b);
    expect(order).toEqual([3, 2, 1]);
    expect(a.errors).toHaveLength(1);
    expect(() => scope.add(() => {})).toThrow();
  });

  it('aborts sleep promptly without leaving a pending wait', async () => {
    const controller = new AbortController();
    const waiting = sleep(60_000, controller.signal);
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not let a slow observer grow unbounded or stop the producer', async () => {
    const hub = new ObservationHub(2);
    const iterator = hub.observe()[Symbol.asyncIterator]();
    const first = iterator.next();
    hub.publish({ type: 'delta', value: 0 });
    await first;
    for (let n = 1; n < 100; n++) hub.publish({ type: 'delta', value: n });
    expect(hub.buffered).toBeLessThanOrEqual(2);
    expect((await iterator.next()).value).toMatchObject({ type: 'resync_required' });
    await iterator.return?.();
    expect(hub.subscribers).toBe(0);
    hub.close();
  });

  it('closes pending observers and keeps an immutable copy of published events', async () => {
    const hub = new ObservationHub();
    const it = hub.observe()[Symbol.asyncIterator]();
    const pending = it.next();
    const event = { type: 'test', value: { n: 1 } };
    hub.publish(event);
    event.value.n = 2;
    expect((await pending).value).toEqual({ type: 'test', value: { n: 1 } });
    const next = it.next();
    hub.close();
    expect((await next).done).toBe(true);
  });
});
