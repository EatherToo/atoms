import type { ModelAdapter, ModelEvent, ModelRequest } from "../contracts.js";

export interface ProviderOptions {
  apiKey: () => string | Promise<string>;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  supportsImages?: boolean;
  contextWindowTokens?: number;
}

/** Protocol implementations own wire encoding, never retries or run scheduling. */
export abstract class ModelProvider implements ModelAdapter {
  abstract readonly id: string;
  readonly supportsImages: boolean;
  readonly contextWindowTokens: number | undefined;

  constructor(protected readonly options: ProviderOptions) {
    this.supportsImages = options.supportsImages ?? true;
    this.contextWindowTokens = options.contextWindowTokens;
  }

  abstract stream(
    request: ModelRequest,
    signal: AbortSignal,
  ): AsyncIterable<ModelEvent>;
}
