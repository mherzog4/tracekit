import type { HarnessName } from "../model/types";

/**
 * Canonical ingest harnesses. CLI flags, discovery, load dispatch, and ATIF
 * round-trips all read this list so a new adapter is registered in one place.
 *
 * Keep this module free of filesystem, SQLite, and Effect imports: detectors
 * import `HarnessName` from the model, and the purity checker walks that graph.
 */
export const HARNESS_NAMES = ["claude-code", "codex-cli", "pi", "opencode", "cursor", "devin"] as const;

/** Zero-config discovery. Cursor and Devin stay opt-in via `--path` or `--harness`. */
export const DEFAULT_DISCOVERY_HARNESSES = ["claude-code", "codex-cli", "pi", "opencode"] as const;

export type RegisteredHarness = (typeof HARNESS_NAMES)[number];

export const HARNESS_CHOICES: readonly RegisteredHarness[] = HARNESS_NAMES;

const ALIASES: Record<string, RegisteredHarness> = {
  "claude-code": "claude-code",
  claude: "claude-code",
  "codex-cli": "codex-cli",
  codex: "codex-cli",
  pi: "pi",
  opencode: "opencode",
  cursor: "cursor",
  composer: "cursor",
  devin: "devin",
};

export function isRegisteredHarness(value: unknown): value is RegisteredHarness {
  return typeof value === "string" && (HARNESS_NAMES as readonly string[]).includes(value);
}

export function inferRegisteredHarness(value: unknown): HarnessName | undefined {
  if (value === "unknown") return "unknown";
  if (typeof value !== "string" || value.length === 0) return undefined;
  const lower = value.toLowerCase();
  const exact = ALIASES[lower];
  if (exact) return exact;
  if (lower.startsWith("claude-")) return "claude-code";
  if (lower.startsWith("codex-")) return "codex-cli";
  if (lower.startsWith("cursor-")) return "cursor";
  if (lower.startsWith("devin-")) return "devin";
  return undefined;
}

export function defaultHarnesses(): RegisteredHarness[] {
  return [...DEFAULT_DISCOVERY_HARNESSES];
}
