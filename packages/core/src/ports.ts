import type { Capabilities, ChatEvent, ChatRequest, ModelArchitecture, ModelInfo, ProviderId, PullProgress, ResidentModel } from "./schemas.ts";

/** Result of probing a backend's default address. */
export interface DetectResult {
  readonly reachable: boolean;
  readonly version?: string;
  readonly warnings: readonly { code: string; message: string; fix?: string }[];
}

/**
 * Port for a local model backend (research 4.2). Behaviour is driven by
 * `capabilities`, never by checking which provider this is.
 */
export interface ModelProvider {
  readonly id: ProviderId;
  readonly label: string;
  readonly baseUrl: string;
  detect(signal: AbortSignal): Promise<DetectResult>;
  listModels(signal: AbortSignal): Promise<ModelInfo[]>;
  capabilities(model: string): Capabilities;
  /** Streams normalized events. Aborting `signal` must stop generation upstream. */
  chat(request: ChatRequest, signal: AbortSignal): AsyncIterable<ChatEvent>;
  loaded?(signal: AbortSignal): Promise<ResidentModel[]>;
  unload?(model: string, signal: AbortSignal): Promise<void>;
  /** Downloads a model by name, streaming progress. Aborting the signal stops the download (it resumes next time). */
  pull?(model: string, signal: AbortSignal): AsyncIterable<PullProgress>;
  /** Introspects model architecture constants, quantization, capabilities and license when supported. */
  showModel?(model: string, signal: AbortSignal): Promise<ModelArchitecture | null>;
  /** Computes dense vector embeddings locally when an embedding checkpoint is available. */
  embed?(model: string, inputs: readonly string[], signal: AbortSignal): Promise<readonly (readonly number[])[]>;
  /** Scores each document against the query with a cross-encoder reranker (capabilities.rerank). */
  rerank?(model: string, query: string, documents: readonly string[], signal: AbortSignal): Promise<readonly { index: number; score: number }[]>;
}

export interface ProviderConfig {
  readonly baseUrl?: string;
}

export type ProviderFactory = (config: ProviderConfig) => ModelProvider;
