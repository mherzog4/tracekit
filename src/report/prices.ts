export const PRICE_TABLE_VERSION = "2026-12-01";

export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface PriceTable {
  version: string;
  currency: "USD";
  unit: "per_million_tokens";
  models: Record<string, ModelPrice>;
}

/** Offline list prices in USD per million tokens. Override with --price-table. */
export const DEFAULT_PRICE_TABLE: PriceTable = {
  version: PRICE_TABLE_VERSION,
  currency: "USD",
  unit: "per_million_tokens",
  models: {
    "claude-sonnet-4-5": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    "claude-sonnet-4": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    "claude-opus-4": { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
    "claude-haiku-4": { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1 },
    "gpt-5": { input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 1.25 },
    "gpt-5.1": { input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 1.25 },
    "gpt-5.2": { input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 1.25 },
    "codex-mini": { input: 1.5, output: 6, cacheRead: 0.375, cacheWrite: 1.5 },
    o3: { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 2 },
    o4: { input: 1.1, output: 4.4, cacheRead: 0.275, cacheWrite: 1.1 },
  },
};

export function lookupPrice(table: PriceTable, model: string | undefined): ModelPrice | undefined {
  if (!model) return undefined;
  if (table.models[model]) return table.models[model];
  const lower = model.toLowerCase();
  for (const [name, price] of Object.entries(table.models)) {
    if (lower === name || lower.startsWith(`${name}-`) || lower.includes(name)) return price;
  }
  return undefined;
}

export function parsePriceTable(value: unknown): PriceTable {
  if (value === null || typeof value !== "object") {
    throw new Error("price table must be a JSON object");
  }
  const record = value as Record<string, unknown>;
  const models = record["models"];
  if (models === null || typeof models !== "object") {
    throw new Error("price table is missing models");
  }
  const parsed: Record<string, ModelPrice> = {};
  for (const [name, raw] of Object.entries(models as Record<string, unknown>)) {
    if (raw === null || typeof raw !== "object") {
      throw new Error(`price table model ${name} is invalid`);
    }
    const row = raw as Record<string, unknown>;
    parsed[name] = {
      input: numberField(row, "input", name),
      output: numberField(row, "output", name),
      cacheRead: numberField(row, "cacheRead", name, 0),
      cacheWrite: numberField(row, "cacheWrite", name, 0),
    };
  }
  return {
    version: typeof record["version"] === "string" ? record["version"] : "custom",
    currency: "USD",
    unit: "per_million_tokens",
    models: parsed,
  };
}

function numberField(row: Record<string, unknown>, key: string, model: string, fallback?: number): number {
  const value = row[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (fallback !== undefined && value === undefined) return fallback;
  throw new Error(`price table model ${model} is missing numeric ${key}`);
}
