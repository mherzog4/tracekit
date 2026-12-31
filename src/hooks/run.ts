import { ingestOneSession } from "../ingest/pipeline";
import type { Finding, HarnessName } from "../model/types";
import { redactValue } from "../redact/redact";
import { DEFAULT_PRICE_TABLE } from "../report/prices";
import { buildWasteReport } from "../report/waste";
import { parseHookInput } from "./payload";
import { resolveSessionPath } from "./resolve";
import { nextContinueCount, readHookState, writeHookState } from "./state";
import {
  DEFAULT_HOOK_MAX_RETRIES,
  DEFAULT_HOOK_TIMEOUT_MS,
  type HookSummary,
  type HookWarning,
  type RunHookOptions,
} from "./types";

export class HookTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`hook timed out after ${timeoutMs}ms`);
    this.name = "HookTimeoutError";
  }
}

export async function runHook(options: RunHookOptions): Promise<HookSummary> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS;
  const started = Date.now();
  if (timeoutMs <= 0) {
    return failOpenSummary(options, started, timeoutMs, {
      code: "timeout",
      message: `hook timed out after ${timeoutMs}ms`,
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await Promise.race([
      executeHook({ ...options, signal: controller.signal }, started, timeoutMs),
      new Promise<HookSummary>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(new HookTimeoutError(timeoutMs)), { once: true });
      }),
    ]);
  } catch (error) {
    const timedOut = error instanceof HookTimeoutError || (error instanceof Error && error.name === "AbortError");
    const warning: HookWarning = timedOut
      ? { code: "timeout", message: `hook timed out after ${timeoutMs}ms` }
      : {
          code: classifyWarning(error),
          message: error instanceof Error ? error.message : String(error),
        };
    return failOpenSummary(options, started, timeoutMs, warning);
  } finally {
    clearTimeout(timer);
  }
}

export function failOpenStdout(summary: HookSummary): string {
  if (!summary.ok) return "{}\n";
  return `${JSON.stringify(summary)}\n`;
}

export function failOpenStderr(summary: HookSummary): string | undefined {
  if (summary.ok && !summary.warning) return undefined;
  return `${JSON.stringify({
    ok: false,
    command: "hook",
    warning: summary.warning ?? { code: "hook_failed", message: "hook failed open" },
  })}\n`;
}

async function executeHook(
  options: RunHookOptions,
  started: number,
  timeoutMs: number,
): Promise<HookSummary> {
  throwIfAborted(options.signal);
  const input = await parseHookInput({
    path: options.path,
    harness: options.harness,
    sessionId: options.sessionId,
    stdinText: options.stdinText,
    env: options.env,
  });

  if (shouldSkipHerdrEvent(input.eventName, input.agentStatus)) {
    return emptySuccess(options, started, timeoutMs, input.harness, {
      code: "skipped",
      message: `herdr event ${input.agentStatus ?? input.eventName ?? "unknown"} is not a completed run`,
    });
  }

  const sessionPath = await resolveSessionPath(input, {
    home: options.home,
    cwd: options.cwd,
    signal: options.signal,
  });
  const ingested = await ingestOneSession({
    path: sessionPath,
    out: options.out,
    harness: input.harness,
    signal: options.signal,
  });

  const waste = buildWasteReport([ingested.session], ingested.findings, DEFAULT_PRICE_TABLE);
  const maxRetries = options.maxRetries ?? DEFAULT_HOOK_MAX_RETRIES;
  const feedback = Boolean(options.feedback);
  const state = await readHookState(options.out);
  const previous = state.sessions[ingested.session.sessionId];
  const retryCount = ingested.findings.length === 0 ? 0 : nextContinueCount(previous);
  const guard = decideContinue({
    feedback,
    findings: ingested.findings,
    stopHookActive: input.stopHookActive,
    retryCount,
    maxRetries,
  });

  throwIfAborted(options.signal);
  state.sessions[ingested.session.sessionId] = {
    fingerprint: ingested.fingerprint,
    continue_count: guard.continueRequested ? retryCount + 1 : retryCount,
    last_run_at: new Date().toISOString(),
  };
  await writeHookState(options.out, state);

  const summary: HookSummary = {
    ok: true,
    command: "hook",
    action: "run",
    harness: ingested.session.harness,
    session_id: ingested.session.sessionId,
    source_path: ingested.sourcePath,
    store: options.out,
    updated: ingested.updated,
    unchanged: ingested.unchanged,
    finding_count: ingested.findings.length,
    findings: ingested.findings.slice(0, 8).map((finding) => ({
      detector: finding.detector,
      severity: finding.severity,
      evidence: finding.evidence,
    })),
    wasted_tokens: waste.totals.wasted_tokens,
    redacted: !options.noRedact,
    feedback,
    continue_requested: guard.continueRequested,
    loop_guard: {
      stop_hook_active: input.stopHookActive,
      retry_count: guard.continueRequested ? retryCount + 1 : retryCount,
      max_retries: maxRetries,
      blocked: guard.blocked,
      reason: guard.reason,
    },
    timeout_ms: timeoutMs,
    elapsed_ms: Date.now() - started,
  };

  if (guard.continueRequested) {
    summary.decision = "block";
    summary.reason = guard.feedbackReason;
    summary.continue = true;
  } else {
    summary.continue = true;
  }

  return options.noRedact ? summary : redactValue(summary);
}

function decideContinue(options: {
  feedback: boolean;
  findings: Finding[];
  stopHookActive: boolean;
  retryCount: number;
  maxRetries: number;
}): { continueRequested: boolean; blocked: boolean; reason?: string; feedbackReason?: string } {
  if (!options.feedback) {
    return { continueRequested: false, blocked: false };
  }
  if (options.findings.length === 0) {
    return { continueRequested: false, blocked: false, reason: "no findings" };
  }
  if (options.stopHookActive) {
    return { continueRequested: false, blocked: true, reason: "stop_hook_active" };
  }
  if (options.retryCount >= options.maxRetries) {
    return { continueRequested: false, blocked: true, reason: "max_retries" };
  }
  const detectors = [...new Set(options.findings.map((finding) => finding.detector))];
  return {
    continueRequested: true,
    blocked: false,
    feedbackReason: `TraceKit found ${options.findings.length} failure mode(s): ${detectors.join(", ")}. Inspect the local TraceKit summary and fix the reported issues before stopping.`,
  };
}

function shouldSkipHerdrEvent(eventName: string | undefined, agentStatus: string | undefined): boolean {
  const event = (eventName ?? "").toLowerCase();
  if (event !== "pane.agent_status_changed" && event !== "agent_status_changed") return false;
  const status = (agentStatus ?? "").toLowerCase();
  return status !== "" && status !== "done" && status !== "idle";
}

function failOpenSummary(
  options: RunHookOptions,
  started: number,
  timeoutMs: number,
  warning: HookWarning,
): HookSummary {
  return {
    ok: false,
    command: "hook",
    action: "run",
    store: options.out,
    updated: false,
    unchanged: false,
    finding_count: 0,
    findings: [],
    wasted_tokens: 0,
    redacted: !options.noRedact,
    feedback: Boolean(options.feedback),
    continue_requested: false,
    loop_guard: {
      stop_hook_active: false,
      retry_count: 0,
      max_retries: options.maxRetries ?? DEFAULT_HOOK_MAX_RETRIES,
      blocked: true,
      reason: warning.code,
    },
    timeout_ms: timeoutMs,
    elapsed_ms: Date.now() - started,
    warning,
    continue: true,
  };
}

function emptySuccess(
  options: RunHookOptions,
  started: number,
  timeoutMs: number,
  harness: HarnessName | undefined,
  warning: HookWarning,
): HookSummary {
  return {
    ...failOpenSummary(options, started, timeoutMs, warning),
    ok: true,
    harness,
    loop_guard: {
      stop_hook_active: false,
      retry_count: 0,
      max_retries: options.maxRetries ?? DEFAULT_HOOK_MAX_RETRIES,
      blocked: false,
      reason: warning.code,
    },
  };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error("hook timed out");
  error.name = "AbortError";
  throw error;
}

function classifyWarning(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/hook input must be|Unexpected token|JSON Parse|is not valid JSON|Unexpected end of JSON/i.test(message)) {
    return "malformed_input";
  }
  if (/not found|does not exist|ENOENT|missing a session/i.test(message)) return "missing_input";
  if (/corrupt|unrecognized|ATIF/i.test(message)) return "invalid_data";
  return "hook_failed";
}
