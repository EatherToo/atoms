import { describe, expect, it } from 'vitest';
import { createWorkerClient, installWorkerHost } from './worker.js';
import { createSession } from '../session.js';
import type { ModelAdapter } from '../contracts.js';

describe('data-only Worker RPC', () => {
  it('cancels a queue-started run without requiring a separately returned run handle', async () => {
    const channel=new MessageChannel();let started!:()=>void;
    const ready=new Promise<void>(resolve=>{started=resolve;});
    const model:ModelAdapter={id:'queue-cancel',async *stream(_request,signal){
      started();await new Promise<void>((_,reject)=>{if(signal.aborted)reject(signal.reason);else signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});
    }};
    const server=installWorkerHost({endpoint:channel.port2,factory:async()=>createSession({model,modelId:'queue-cancel'})});
    const client=createWorkerClient(channel.port1);
    try{
      const session=await client.createSession({});
      await session.enqueue({text:'queued'});await ready;
      await session.cancelActive();await session.waitForIdle();
      expect((await session.getSnapshot()).lastResult?.status).toBe('cancelled');
    }finally{client.close();await server.close();channel.port1.close();channel.port2.close();}
  });
  it('exposes explicit queue resume, cancellation and idle settlement remotely', async () => {
    const channel = new MessageChannel();
    let calls=0,started!:()=>void;
    const ready=new Promise<void>(resolve=>{started=resolve;});
    const model:ModelAdapter={id:'queue',async *stream(_request,signal){
      calls++;
      if(calls===1){started();await new Promise<void>((_,reject)=>{if(signal.aborted)reject(signal.reason);else signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});}
      yield {type:'text',delta:'queued result'};yield {type:'finish',reason:'stop'};
    }};
    const server=installWorkerHost({endpoint:channel.port2,factory:async()=>createSession({model,modelId:'queue'})});
    const client=createWorkerClient(channel.port1);
    try{
      const session=await client.createSession({});
      const run=await session.start({text:'first'});await ready;
      const cancelled=await session.enqueue({text:'discard'});
      await run.cancel();await run.result;
      expect(await session.cancelInput(cancelled, "cancel-test")).toMatchObject({ outcome: "withdrawn" });
      expect((await session.getSnapshot()).inbox).toHaveLength(0);
      await session.enqueue({text:'next'});
      expect(calls).toBe(1);
      await session.resumeQueue();await session.waitForIdle();
      expect(calls).toBe(2);
      expect((await session.getSnapshot()).messages.at(-1)?.content).toBe('queued result');
    }finally{client.close();await server.close();channel.port1.close();channel.port2.close();}
  });
  it('creates sessions, runs models and reads snapshots through a real MessageChannel', async () => {
    const channel = new MessageChannel();
    const model: ModelAdapter = { id: 'test', async *stream() { yield { type: 'text', delta: 'worker result' }; yield { type: 'finish', reason: 'stop' }; } };
    const server = installWorkerHost({ endpoint: channel.port2, factory: async () => createSession({ model, modelId: 'm' }) });
    const client = createWorkerClient(channel.port1);
    try {
      const session = await client.createSession({});
      const run = await session.start({ text: 'hello' });
      expect((await run.result).status).toBe('completed');
      expect((await session.getSnapshot()).messages.at(-1)?.content).toBe('worker result');
      await session.close();
      await expect(session.start({ text: 'late' })).rejects.toThrow();
    } finally { client.close(); await server.close(); channel.port1.close(); channel.port2.close(); }
  });

  it('supports remote cancellation without serializing functions or AbortSignals', async () => {
    const channel = new MessageChannel();
    const model: ModelAdapter = { id: 'test', async *stream(_request, signal) {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      signal.throwIfAborted();
    } };
    const server = installWorkerHost({ endpoint: channel.port2, factory: async () => createSession({ model, modelId: 'm' }) });
    const client = createWorkerClient(channel.port1);
    try {
      const session = await client.createSession({});
      const run = await session.start({ text: 'wait' });
      await run.cancel();
      expect((await run.result).status).toBe('cancelled');
    } finally { client.close(); await server.close(); channel.port1.close(); channel.port2.close(); }
  });
});
