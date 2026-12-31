import type { DetectorId, Finding, HarnessName, Severity } from "../model/types";

export const HOOK_TARGETS = ["claude-code", "codex", "pi", "herdr"] as const;
export type HookTarget = (typeof HOOK_TARGETS)[number];

export const HOOK_SCOPES = ["user", "project"] as const;
export type HookScope = (typeof HOOK_SCOPES)[number];

export const DEFAULT_HOOK_TIMEOUT_MS = 10_000;
export const DEFAULT_HOOK_MAX_RETRIES = 1;
export const HOOK_STATUS_MESSAGE = "TraceKit post-run analysis";

export interface HookWarning {
  code: string;
  message: string;
}

export interface HookFindingSummary {
  detector: DetectorId;
  severity: Severity;
  evidence: string;
}

export interface HookLoopGuard {
  stop_hook_active: boolean;
  retry_count: number;
  max_retries: number;
  blocked: boolean;
  reason?: string;
}

export interface HookSummary {
  ok: boolean;
  command: "hook";
  action: "run";
  harness?: HarnessName | "herdr";
  session_id?: string;
  source_path?: string;
  store: string;
  updated: boolean;
  unchanged: boolean;
  finding_count: number;
  findings: HookFindingSummary[];
  wasted_tokens: number;
  redacted: boolean;
  feedback: boolean;
  continue_requested: boolean;
  loop_guard: HookLoopGuard;
  timeout_ms: number;
  elapsed_ms: number;
  warning?: HookWarning;
  decision?: "block";
  reason?: string;
  continue?: boolean;
}

export interface ParsedHookInput {
  harness?: HarnessName;
  sessionId?: string;
  sessionPath?: string;
  cwd?: string;
  stopHookActive: boolean;
  eventName?: string;
  agentStatus?: string;
  source: "flag" | "stdin" | "env" | "herdr" | "pi" | "unknown";
  raw: Record<string, unknown>;
}

export interface RunHookOptions {
  path?: string;
  harness?: HarnessName;
  sessionId?: string;
  out: string;
  timeoutMs?: number;
  feedback?: boolean;
  maxRetries?: number;
  noRedact?: boolean;
  stdinText?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  cwd?: string;
  signal?: AbortSignal;
}

export interface HookInstallResult {
  ok: true;
  command: "hook";
  action: "install" | "uninstall" | "print";
  scope: HookScope;
  targets: HookTarget[];
  files: Array<{ target: HookTarget; path: string; changed: boolean }>;
  templates?: Record<string, unknown>;
}

export type { Finding };
