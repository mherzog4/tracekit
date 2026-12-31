export interface LlmPrice {
  inputPerMTok: number;
  outputPerMTok: number;
}

export interface LlmBudgetState {
  maxTokens: number;
  maxCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  estimatedUsd: number;
  exhausted: boolean;
}

const KNOWN_PRICES: Record<string, LlmPrice> = {
  "gpt-4o-mini": { inputPerMTok: 0.15, outputPerMTok: 0.6 },
  "gpt-4o": { inputPerMTok: 2.5, outputPerMTok: 10 },
  "gpt-4.1-mini": { inputPerMTok: 0.4, outputPerMTok: 1.6 },
  "gpt-4.1": { inputPerMTok: 2, outputPerMTok: 8 },
  "gpt-5": { inputPerMTok: 1.25, outputPerMTok: 10 },
  "gpt-5-mini": { inputPerMTok: 0.25, outputPerMTok: 2 },
  "claude-haiku-4": { inputPerMTok: 0.8, outputPerMTok: 4 },
  "claude-3-5-haiku-latest": { inputPerMTok: 0.8, outputPerMTok: 4 },
  "claude-sonnet-4-5": { inputPerMTok: 3, outputPerMTok: 15 },
  "claude-sonnet-4": { inputPerMTok: 3, outputPerMTok: 15 },
};

const CONSERVATIVE_PAID_PRICE: LlmPrice = { inputPerMTok: 15, outputPerMTok: 75 };

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function resolveLlmPrice(
  provider: string,
  model: string,
  override?: { inputCostPerMTok?: number; outputCostPerMTok?: number },
): LlmPrice {
  if (override?.inputCostPerMTok !== undefined && override.outputCostPerMTok !== undefined) {
    return { inputPerMTok: override.inputCostPerMTok, outputPerMTok: override.outputCostPerMTok };
  }
  if (provider === "ollama" || provider === "stub") {
    return { inputPerMTok: 0, outputPerMTok: 0 };
  }
  const exact = KNOWN_PRICES[model];
  if (exact) return exact;
  const lower = model.toLowerCase();
  for (const [name, price] of Object.entries(KNOWN_PRICES)) {
    if (lower.includes(name)) return price;
  }
  return CONSERVATIVE_PAID_PRICE;
}

export function createBudget(maxTokens: number, maxCostUsd: number): LlmBudgetState {
  return {
    maxTokens,
    maxCostUsd,
    inputTokens: 0,
    outputTokens: 0,
    estimatedUsd: 0,
    exhausted: false,
  };
}

export function canSpend(
  budget: LlmBudgetState,
  estimatedInputTokens: number,
  estimatedOutputTokens: number,
  price: LlmPrice,
): boolean {
  const nextTokens = budget.inputTokens + budget.outputTokens + estimatedInputTokens + estimatedOutputTokens;
  if (nextTokens > budget.maxTokens) return false;
  const nextCost =
    budget.estimatedUsd +
    (estimatedInputTokens / 1_000_000) * price.inputPerMTok +
    (estimatedOutputTokens / 1_000_000) * price.outputPerMTok;
  return nextCost <= budget.maxCostUsd + Number.EPSILON;
}

export function recordSpend(
  budget: LlmBudgetState,
  inputTokens: number,
  outputTokens: number,
  price: LlmPrice,
): void {
  budget.inputTokens += Math.max(0, inputTokens);
  budget.outputTokens += Math.max(0, outputTokens);
  budget.estimatedUsd +=
    (Math.max(0, inputTokens) / 1_000_000) * price.inputPerMTok +
    (Math.max(0, outputTokens) / 1_000_000) * price.outputPerMTok;
  if (budget.inputTokens + budget.outputTokens > budget.maxTokens || budget.estimatedUsd > budget.maxCostUsd) {
    budget.exhausted = true;
  }
}
