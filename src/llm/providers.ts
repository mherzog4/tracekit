import type { LlmCompletion, LlmCompletionRequest, LlmProvider, LlmProviderId } from "./types";

export interface HttpLlmProviderOptions {
  provider: LlmProviderId;
  model: string;
  endpoint: string;
  apiKey?: string;
  fetchFn?: typeof fetch;
}

export function defaultEndpoint(provider: LlmProviderId): string {
  if (provider === "anthropic") return "https://api.anthropic.com";
  if (provider === "ollama") return "http://127.0.0.1:11434";
  return "https://api.openai.com/v1";
}

export function defaultModel(provider: LlmProviderId): string {
  if (provider === "anthropic") return "claude-3-5-haiku-latest";
  if (provider === "ollama") return "llama3.2";
  return "gpt-4o-mini";
}

export function resolveApiKey(provider: LlmProviderId, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const generic = env["TRACEKIT_LLM_API_KEY"]?.trim();
  if (generic) return generic;
  if (provider === "anthropic") return env["ANTHROPIC_API_KEY"]?.trim() || undefined;
  if (provider === "openai") return env["OPENAI_API_KEY"]?.trim() || undefined;
  return env["OLLAMA_API_KEY"]?.trim() || undefined;
}

export function createHttpLlmProvider(options: HttpLlmProviderOptions): LlmProvider {
  assertSafeEndpoint(options.endpoint);
  const fetchFn = options.fetchFn ?? fetch;
  return {
    id: options.provider,
    model: options.model,
    cacheNamespace: cacheNamespaceFor(options.provider, options.model, options.endpoint),
    async complete(request) {
      if (options.provider !== "ollama" && !options.apiKey) {
        throw new Error(`missing API key for ${options.provider}`);
      }
      if (options.provider === "anthropic") {
        return completeAnthropic(fetchFn, options, request);
      }
      return completeOpenAiCompatible(fetchFn, options, request);
    },
  };
}

export function createStubLlmProvider(
  handler: (request: LlmCompletionRequest) => LlmCompletion | Promise<LlmCompletion>,
  model = "stub-model",
  cacheNamespace = `stub:${model}`,
): LlmProvider {
  return {
    id: "stub",
    model,
    cacheNamespace,
    complete: async (request) => handler(request),
  };
}

export function assertSafeEndpoint(endpoint: string): void {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error(`invalid LLM endpoint: ${endpoint}`);
  }
  if (url.username || url.password) {
    throw new Error("LLM endpoint must not include credentials");
  }
  if (url.protocol === "https:") return;
  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return;
  throw new Error("LLM endpoint must use HTTPS, or HTTP on loopback only");
}

export function cacheNamespaceFor(provider: string, model: string, endpoint: string): string {
  const url = new URL(endpoint);
  url.username = "";
  url.password = "";
  url.hash = "";
  return `${provider}:${model}:${url.toString().replace(/\/+$/, "")}`;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0:0:0:0:0:0:0:1";
}

async function completeOpenAiCompatible(
  fetchFn: typeof fetch,
  options: HttpLlmProviderOptions,
  request: LlmCompletionRequest,
): Promise<LlmCompletion> {
  const url = openAiCompatibleUrl(options);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.apiKey) headers["authorization"] = `Bearer ${options.apiKey}`;
  const body: Record<string, unknown> = {
    model: options.model,
    temperature: 0,
    max_tokens: request.maxOutputTokens,
    messages: [
      { role: "system", content: request.system },
      { role: "user", content: request.user },
    ],
  };
  if (options.provider === "openai") {
    body["response_format"] = { type: "json_object" };
  }
  const response = await fetchWithTimeout(fetchFn, url, { method: "POST", headers, body: JSON.stringify(body) }, request.timeoutMs);
  const json = (await readJson(response)) as {
    choices?: Array<{ message?: { content?: unknown } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
    error?: { message?: string };
  };
  if (!response.ok) {
    throw new Error(json.error?.message ?? `LLM HTTP ${response.status}`);
  }
  const text = contentToText(json.choices?.[0]?.message?.content);
  return {
    text,
    inputTokens: json.usage?.prompt_tokens ?? estimateFromRequest(request),
    outputTokens: json.usage?.completion_tokens ?? estimateTokens(text),
  };
}

async function completeAnthropic(
  fetchFn: typeof fetch,
  options: HttpLlmProviderOptions,
  request: LlmCompletionRequest,
): Promise<LlmCompletion> {
  const url = anthropicUrl(options.endpoint);
  const response = await fetchWithTimeout(
    fetchFn,
    url,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": options.apiKey ?? "",
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: options.model,
        max_tokens: request.maxOutputTokens,
        temperature: 0,
        system: request.system,
        messages: [{ role: "user", content: request.user }],
      }),
    },
    request.timeoutMs,
  );
  const json = (await readJson(response)) as {
    content?: Array<{ type?: string; text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
    error?: { message?: string };
  };
  if (!response.ok) {
    throw new Error(json.error?.message ?? `LLM HTTP ${response.status}`);
  }
  const text = (json.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
  return {
    text,
    inputTokens: json.usage?.input_tokens ?? estimateFromRequest(request),
    outputTokens: json.usage?.output_tokens ?? estimateTokens(text),
  };
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal });
  } catch (error) {
    if (signal.aborted) throw new Error(`LLM request timed out after ${timeoutMs}ms`);
    throw error;
  }
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("LLM response was not JSON");
  }
}

function openAiCompatibleUrl(options: HttpLlmProviderOptions): string {
  const endpoint = options.endpoint.replace(/\/+$/, "");
  if (endpoint.includes("/chat/completions")) return endpoint;
  if (endpoint.endsWith("/v1")) return `${endpoint}/chat/completions`;
  return `${endpoint}/v1/chat/completions`;
}

function anthropicUrl(endpoint: string): string {
  const trimmed = endpoint.replace(/\/+$/, "");
  if (trimmed.endsWith("/v1/messages")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/messages`;
  return `${trimmed}/v1/messages`;
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (isObject(part) && typeof part["text"] === "string" ? part["text"] : ""))
      .join("");
  }
  return "";
}

function estimateFromRequest(request: LlmCompletionRequest): number {
  return Math.max(1, Math.ceil((request.system.length + request.user.length) / 4));
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
