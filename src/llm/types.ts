export const LLM_PROVIDERS = ["openai", "anthropic", "ollama"] as const;

export type LlmProviderId = (typeof LLM_PROVIDERS)[number];

export interface LlmCompletionRequest {
  system: string;
  user: string;
  maxOutputTokens: number;
  timeoutMs: number;
}

export interface LlmCompletion {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface LlmProvider {
  readonly id: string;
  readonly model: string;
  /** Distinguishes endpoints that serve the same provider/model name. Never includes credentials. */
  readonly cacheNamespace: string;
  complete(request: LlmCompletionRequest): Promise<LlmCompletion>;
}

export interface ClusterName {
  label: string;
  summary: string;
}

export interface ClusterSummaryPayload {
  cluster_id: string;
  detector: string;
  cluster_key: string;
  severity: string;
  count: number;
  session_count: number;
  evidence: string[];
}

export interface LlmUsageReport {
  enabled: true;
  provider: string;
  model: string;
  cache_hits: number;
  calls: number;
  fallbacks: number;
  input_tokens: number;
  output_tokens: number;
  estimated_usd: number;
  budget_exhausted: boolean;
  max_tokens: number;
  max_cost_usd: number;
}

export interface NameClustersOptions {
  provider: LlmProvider;
  cachePath: string;
  maxTokens: number;
  maxCostUsd: number;
  timeoutMs: number;
  inputCostPerMTok?: number;
  outputCostPerMTok?: number;
}

export const DEFAULT_MAX_LLM_TOKENS = 100_000;
export const DEFAULT_MAX_LLM_COST_USD = 0.25;
export const DEFAULT_LLM_TIMEOUT_MS = 20_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 200;

export const MAX_LABEL_CHARS = 80;
export const MAX_SUMMARY_CHARS = 400;
export const MAX_EVIDENCE_SAMPLES = 3;
export const MAX_EVIDENCE_CHARS = 240;
export const MAX_CLUSTER_KEY_CHARS = 160;
export const MAX_PAYLOAD_CHARS = 2_000;
