import { createHash } from "node:crypto";
import { NEAR_DUPLICATE_JACCARD } from "./types";

export function exactFingerprint(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function isNearDuplicate(left: string, right: string, threshold = NEAR_DUPLICATE_JACCARD): boolean {
  if (left === right) return true;
  const a = shingles(normalizeText(left));
  const b = shingles(normalizeText(right));
  if (a.size === 0 && b.size === 0) return true;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? true : intersection / union >= threshold;
}

export function dedupExamples<T>(
  rows: T[],
  options: {
    exactKey: (row: T) => unknown;
    nearText: (row: T) => string;
    quality: (row: T) => number;
    id: (row: T) => string;
  },
): T[] {
  const ranked = [...rows].sort((left, right) => {
    const quality = options.quality(right) - options.quality(left);
    if (quality !== 0) return quality;
    return options.id(left).localeCompare(options.id(right));
  });
  const kept: T[] = [];
  const seenExact = new Set<string>();
  for (const row of ranked) {
    const fingerprint = exactFingerprint(options.exactKey(row));
    if (seenExact.has(fingerprint)) continue;
    const text = options.nearText(row);
    if (kept.some((existing) => isNearDuplicate(options.nearText(existing), text))) continue;
    seenExact.add(fingerprint);
    kept.push(row);
  }
  return kept.sort((left, right) => options.id(left).localeCompare(options.id(right)));
}

export function normalizeText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function shingles(text: string): Set<string> {
  const tokens = text.split(" ").filter(Boolean);
  const out = new Set<string>();
  if (tokens.length < 3) {
    if (text) out.add(text);
    return out;
  }
  for (let i = 0; i <= tokens.length - 3; i++) {
    out.add(tokens.slice(i, i + 3).join(" "));
  }
  return out;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right));
    const out: Record<string, unknown> = {};
    for (const [key, nested] of entries) out[key] = sortValue(nested);
    return out;
  }
  return value;
}
