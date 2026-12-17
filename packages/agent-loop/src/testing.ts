import { jsonData, newId } from './contracts.js';
import type { JsonValue, ModelAdapter, ModelEvent, ModelRequest } from './contracts.js';

export function textResponse(text: string, usage = { inputTokens: 10, outputTokens: 2 }): ModelEvent[] {
  return [{ type: 'text', delta: text }, { type: 'usage', usage }, { type: 'finish', reason: 'stop' }];
}
export function toolResponse(name: string, args: JsonValue, id = newId()): ModelEvent[] {
  return [
    { type: 'tool.start', id, name }, { type: 'tool.delta', id, delta: JSON.stringify(args) },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 2 } }, { type: 'finish', reason: 'tool_calls' }
  ];
}
export function createScriptedModel(initial: readonly (readonly ModelEvent[] | ((request: ModelRequest) => readonly ModelEvent[]))[]): ModelAdapter & { requests: ModelRequest[] } {
  const steps = [...initial], requests: ModelRequest[] = [];
  return {
    id: 'scripted', requests,
    async *stream(request, signal) {
      signal.throwIfAborted(); requests.push(structuredClone(request));
      const step = steps.shift();
      if (!step) throw new Error('Scripted model exhausted: unexpected request');
      for (const event of typeof step === 'function' ? step(request) : step) {
        signal.throwIfAborted(); yield event;
      }
    }
  };
}
export { createMemoryJournal } from './journal.js';
export { createMemorySkillSource } from './skills.js';
export { createMemoryOwnership } from './browser/storage.js';
export { jsonData };
