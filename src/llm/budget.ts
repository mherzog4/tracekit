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

export interface TokenReservation {
  inputTokens: number;
  outputTokens: number;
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
const REQUEST_FRAMING_TOKENS = 24;

/** Conservative upper bound: one token per UTF-8 byte, plus a small framing pad. */
export function estimateTokens(text: string): number {
  return Math.max(1, new TextEncoder().encode(text).length + 8);
}

export function estimateRequestInputTokens(system: string, user: string): number {
  return estimateTokens(system) + estimateTokens(user) + REQUEST_FRAMING_TOKENS;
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

export function remainingTokens(budget: LlmBudgetState): number {
  return Math.max(0, budget.maxTokens - budget.inputTokens - budget.outputTokens);
}

export function affordableOutputTokens(
  budget: LlmBudgetState,
  estimatedInputTokens: number,
  desiredOutputTokens: number,
  price: LlmPrice,
): number {
  const remaining = remainingTokens(budget) - estimatedInputTokens;
  if (remaining < 1) return 0;
  let output = Math.min(desiredOutputTokens, remaining);
  if (price.outputPerMTok > 0) {
    const remainingCost =
      budget.maxCostUsd -
      budget.estimatedUsd -
      (estimatedInputTokens / 1_000_000) * price.inputPerMTok;
    if (remainingCost <= 0) return 0;
    const costLimited = Math.floor((remainingCost * 1_000_000) / price.outputPerMTok);
    output = Math.min(output, costLimited);
  } else if (
    budget.estimatedUsd + (estimatedInputTokens / 1_000_000) * price.inputPerMTok >
    budget.maxCostUsd + Number.EPSILON
  ) {
    return 0;
  }
  return Math.max(0, output);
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
  markExhausted(budget);
}

export function reserveSpend(
  budget: LlmBudgetState,
  reservation: TokenReservation,
  price: LlmPrice,
): void {
  recordSpend(budget, reservation.inputTokens, reservation.outputTokens, price);
}

export function reconcileSpend(
  budget: LlmBudgetState,
  reservation: TokenReservation,
  actualInputTokens: number,
  actualOutputTokens: number,
  price: LlmPrice,
): void {
  const inputDelta = Math.max(0, actualInputTokens) - reservation.inputTokens;
  const outputDelta = Math.max(0, actualOutputTokens) - reservation.outputTokens;
  budget.inputTokens = Math.max(0, budget.inputTokens + inputDelta);
  budget.outputTokens = Math.max(0, budget.outputTokens + outputDelta);
  budget.estimatedUsd = Math.max(
    0,
    budget.estimatedUsd +
      (inputDelta / 1_000_000) * price.inputPerMTok +
      (outputDelta / 1_000_000) * price.outputPerMTok,
  );
  markExhausted(budget);
}

function markExhausted(budget: LlmBudgetState): void {
  if (budget.inputTokens + budget.outputTokens >= budget.maxTokens || budget.estimatedUsd >= budget.maxCostUsd) {
    budget.exhausted = true;
  }
}
