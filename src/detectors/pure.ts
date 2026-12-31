import { actionCommand, actionPath, isEditAction, isShellAction, normalizeCommand } from "../model/helpers";
import type { NormalizedAction, NormalizedStep } from "../model/types";

export const SHELL_RETRY_MIN_REPEATS = 3;
export const SHELL_RETRY_SIMILARITY = 0.8;
export const EDIT_THRASH_MIN_EDITS = 3;
export const EDIT_THRASH_STEP_WINDOW = 12;
export const CONTEXT_ROT_STEP_WINDOW = 8;
export const CONTEXT_ROT_RESTATE_JACCARD = 0.55;
export const CONTEXT_ROT_SUCCESS_DROP = 0.3;
export const TOKEN_BURN_THRESHOLD = 20_000;
export const TOKEN_BURN_HIGH = 50_000;
export const TOKEN_BURN_COST_USD = 1;
export const TOKEN_BURN_COST_HIGH_USD = 2;

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5]?[0-9a-f]{3}-[89ab]?[0-9a-f]{3}-[0-9a-f]{12}\b/gi;
const TEMP_ID = /\b(?:toolu_|call_|agent-|ag-|tmp-|temp-|sess-|traj-)[a-z0-9_-]+\b/gi;
export function actionFailed(action: NormalizedAction): boolean {
  return action.errored || (action.exitCode !== undefined && action.exitCode !== 0);
}

export function actionSucceeded(action: NormalizedAction): boolean {
  return !actionFailed(action);
}

export function isReadAction(action: NormalizedAction): boolean {
  if (action.canonicalType === "file_read") return true;
  const name = action.name.toLowerCase();
  return name === "read" || name === "read_file" || name === "cat" || name === "view";
}

export function isSearchAction(action: NormalizedAction): boolean {
  if (action.canonicalType === "file_search" || action.canonicalType === "search") return true;
  const name = action.name.toLowerCase();
  return name === "grep" || name === "glob" || name === "search" || name === "find";
}

export function commandOf(action: NormalizedAction): string | undefined {
  return actionCommand(action);
}

export function pathOf(action: NormalizedAction): string | undefined {
  return actionPath(action);
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j] ?? 0;
  }
  return prev[b.length] ?? 0;
}

export function stringSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const max = Math.max(a.length, b.length);
  if (max === 0) return 1;
  return 1 - levenshtein(a, b) / max;
}

export function commandsSimilar(a: string, b: string, threshold = SHELL_RETRY_SIMILARITY): boolean {
  return stringSimilarity(normalizeCommand(a), normalizeCommand(b)) >= threshold;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_./-]+/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 1);
}

export function jaccard(a: string, b: string): number {
  const left = new Set(tokenize(a));
  const right = new Set(tokenize(b));
  if (left.size === 0 && right.size === 0) return 1;
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const token of left) {
    if (right.has(token)) intersection += 1;
  }
  return intersection / (left.size + right.size - intersection);
}

export function normalizeClusterKey(key: string): string {
  let value = key.replace(/\\/g, "/").trim().toLowerCase();
  value = value.replace(UUID, "<id>");
  value = value.replace(TEMP_ID, "<id>");
  if (!value.includes(" ") && value.includes("/")) {
    const parts = value.split("/").filter(Boolean);
    value = parts.slice(-2).join("/");
  }
  value = value.replace(/\b\d+\b/g, "<n>");
  value = value.replace(/\s+/g, " ").trim();
  return value.length > 0 ? value : key.trim().toLowerCase();
}

const VERIFICATION_COMMAND =
  /(?:^|[;&|]\s*|\s)(?:(?:npx|pnpm|yarn|bunx|uvx)\s+)?(?:pytest|py\.test|vitest|jest|mocha|eslint|ruff|mypy|pyright|biome(?:\s+check)?|tsc|typecheck|cargo\s+test|go\s+test|mvn\s+test|gradle(?:w)?\s+test|npm\s+test|pnpm\s+test|yarn\s+test|bun\s+test|python(?:3)?\s+-m\s+pytest|make\s+test|just\s+test)(?:\s|$)/i;

const NON_VERIFICATION_TEST_WORD =
  /\b(?:cat|less|head|tail|ls|echo|git\s+(?:add|commit|diff|status)|mkdir|touch|cp|mv)\b/i;

export function isVerificationCommand(command: string): boolean {
  const normalized = command.replace(/\s+/g, " ").trim();
  if (!normalized) return false;
  if (NON_VERIFICATION_TEST_WORD.test(normalized) && !VERIFICATION_COMMAND.test(normalized)) {
    return false;
  }
  return VERIFICATION_COMMAND.test(normalized);
}

export function isVerificationAction(action: NormalizedAction): boolean {
  if (!isShellAction(action)) return false;
  const command = commandOf(action);
  return Boolean(command && isVerificationCommand(command));
}

export function stepTimestampMs(step: NormalizedStep): number | undefined {
  const raw = step.startTime ?? step.endTime;
  if (!raw) return undefined;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : undefined;
}

export function editPayload(action: NormalizedAction): { before?: string; after?: string } {
  const args = action.arguments;
  const before = firstString(args, ["old_string", "oldString", "old_str", "before"]);
  const after = firstString(args, ["new_string", "newString", "new_str", "after", "contents", "content", "text"]);
  return { before, after };
}

export function isRevertEdit(previous: NormalizedAction, current: NormalizedAction): boolean {
  const prev = editPayload(previous);
  const next = editPayload(current);
  if (prev.before && next.after && prev.before === next.after) return true;
  if (prev.after && next.before && prev.after === next.before && next.after && prev.before && next.after === prev.before) {
    return true;
  }
  if (prev.after && next.after && prev.before && next.after === prev.before) return true;
  return false;
}

export function isRestoreCommand(command: string, path: string): boolean {
  const normalized = normalizeCommand(command);
  const target = path.replace(/\\/g, "/").toLowerCase();
  const base = target.split("/").pop() ?? target;
  if (!normalized.includes(target) && !normalized.includes(base)) return false;
  return /\bgit\s+(?:checkout|restore|reset)\b/.test(normalized);
}

function firstString(args: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

export { isEditAction, isShellAction, normalizeCommand };
