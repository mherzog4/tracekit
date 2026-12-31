import { fillAction } from "../adapters/canonical-fill";
import type {
  HarnessName,
  Metrics,
  NormalizedAction,
  NormalizedSession,
  NormalizedStep,
  NormalizedTrajectory,
} from "../model/types";
import { commandFromArgs, parseMcpName } from "./canonical";
import {
  TRACEKIT_SESSION_NAMESPACE,
  TRACEKIT_SESSION_NAMESPACE_ALIASES,
} from "./constants";
import { consolidateEventsJsonl } from "./consolidate";
import {
  attachActionPreserve,
  attachPreserve,
  attachStepPreserve,
  attachTrajectoryPreserve,
  type PreservedAction,
  type PreservedSession,
  type PreservedStep,
} from "./preserve";
import type { AtifRecord } from "./schema";
import { validateAtifJsonl } from "./validator";

export function sessionsFromAtifJsonl(text: string, sourcePath = "memory"): NormalizedSession[] {
  const validated = validateAtifJsonl(text, { strict: true });
  const documentType = validated.documentType ?? sniffDocumentType(text);
  if (documentType === "events") {
    const consolidated = consolidateEventsJsonl(text);
    return sessionsFromAtifJsonl(consolidated, sourcePath);
  }
  if (!validated.ok) {
    const first = validated.issues[0];
    throw new Error(
      `invalid ATIF document${first ? ` at line ${first.line}: ${first.message}` : ""}`,
    );
  }
  return sessionsFromRecords(validated.records, sourcePath);
}

export function sessionsFromRecords(records: AtifRecord[], sourcePath: string): NormalizedSession[] {
  const sessions = new Map<string, NormalizedSession>();
  const trajectories = new Map<string, NormalizedTrajectory>();
  const preserves = new Map<string, PreservedSession>();

  const ensurePreserve = (sessionId: string): PreservedSession => {
    const existing = preserves.get(sessionId);
    if (existing) return existing;
    const created: PreservedSession = { trajectories: {}, extensions: [] };
    preserves.set(sessionId, created);
    return created;
  };

  for (const record of records) {
    if (record.type === "session") {
      const ext = sessionExtension(record.session.extensions);
      const harness = inferHarness(ext?.["harness"]) ?? "unknown";
      const session: NormalizedSession = {
        sessionId: record.session_id,
        harness,
        cwd: typeof ext?.["cwd"] === "string" ? ext["cwd"] : undefined,
        sourcePath: typeof ext?.["source_path"] === "string" ? ext["source_path"] : sourcePath,
        trajectories: [],
      };
      sessions.set(record.session_id, session);
      const preserve = ensurePreserve(record.session_id);
      preserve.session = record.session as unknown as Record<string, unknown>;
    }
    if (record.type === "trajectory") {
      const sessionId = record.session_id ?? record.trajectory_id;
      if (!sessions.has(sessionId)) {
        sessions.set(sessionId, {
          sessionId,
          harness: inferHarness(record.trajectory.agent?.name) ?? "unknown",
          sourcePath,
          trajectories: [],
        });
      }
      const session = sessions.get(sessionId)!;
      if (session.harness === "unknown") {
        session.harness = inferHarness(record.trajectory.agent?.name) ?? "unknown";
      }
      const env = record.trajectory.environments?.[0] as Record<string, unknown> | undefined;
      const trajectory: NormalizedTrajectory = {
        trajectoryId: record.trajectory_id,
        sessionId,
        harness: session.harness,
        cwd: typeof env?.["cwd"] === "string" ? env["cwd"] : session.cwd,
        model:
          typeof (record.trajectory.agent?.model as Record<string, unknown> | undefined)?.["name"] ===
          "string"
            ? String((record.trajectory.agent?.model as Record<string, unknown>)["name"])
            : undefined,
        agentName: record.trajectory.agent?.name,
        parentTrajectoryId: record.trajectory.parent_trajectory_id,
        parentReason: record.trajectory.parent_reason,
        parentStepId: record.trajectory.parent_step_id,
        parentStepsExcluded: record.trajectory.parent_steps_excluded,
        steps: [],
        status: record.trajectory.status,
        sourcePath: session.sourcePath,
        childTrajectoryIds: record.trajectory.child_trajectory_ids
          ? [...record.trajectory.child_trajectory_ids]
          : undefined,
        startTime: record.trajectory.start_time,
        endTime: record.trajectory.end_time,
      };
      trajectories.set(record.trajectory_id, trajectory);
      session.trajectories.push(trajectory);
      const preserve = ensurePreserve(sessionId);
      preserve.trajectories[record.trajectory_id] = {
        raw: record.trajectory as unknown as Record<string, unknown>,
        steps: {},
      };
      attachTrajectoryPreserve(trajectory, preserve.trajectories[record.trajectory_id]!);
    }
    if (record.type === "step") {
      const trajectory = trajectories.get(record.trajectory_id);
      if (!trajectory) continue;
      const step = stepFromAtif(record, trajectory.cwd);
      trajectory.steps.push(step);
      const sessionId = trajectory.sessionId;
      const preserve = ensurePreserve(sessionId);
      const trajPreserve = preserve.trajectories[record.trajectory_id];
      if (trajPreserve && step.stepId) {
        const preservedStep = preservedStepFromRecord(record);
        trajPreserve.steps[step.stepId] = preservedStep;
        attachStepPreserve(step, preservedStep);
        for (const action of step.actions) {
          const preservedAction = preservedStep.actions[action.actionId];
          if (preservedAction) attachActionPreserve(action, preservedAction);
        }
      }
    }
    if (record.type === "extension") {
      const sessionId =
        record.session_id ??
        (record.trajectory_id ? trajectories.get(record.trajectory_id)?.sessionId : undefined) ??
        [...sessions.keys()][0];
      if (!sessionId) continue;
      if (!sessions.has(sessionId)) {
        sessions.set(sessionId, {
          sessionId,
          harness: "unknown",
          sourcePath,
          trajectories: [],
        });
      }
      ensurePreserve(sessionId).extensions.push(record as unknown as Record<string, unknown>);
    }
  }

  for (const session of sessions.values()) {
    const preserve = preserves.get(session.sessionId);
    if (preserve) attachPreserve(session, preserve);
  }

  return [...sessions.values()];
}

function preservedStepFromRecord(record: Extract<AtifRecord, { type: "step" }>): PreservedStep {
  const actions: Record<string, PreservedAction> = {};
  for (const action of record.step.actions ?? []) {
    actions[action.action_id] = {
      raw: action as unknown as Record<string, unknown>,
      canonical: action.canonical as PreservedAction["canonical"],
      output: action.output as PreservedAction["output"],
      end_time: action.end_time,
      start_time: action.start_time,
    };
  }
  return {
    raw: record.step as unknown as Record<string, unknown>,
    content: record.step.content as PreservedStep["content"],
    actions,
  };
}

function stepFromAtif(
  record: Extract<AtifRecord, { type: "step" }>,
  cwd?: string,
): NormalizedStep {
  const content = record.step.content ?? [];
  const text = content
    .filter((part) => part.type === "text" || part.text)
    .map((part) => part.text ?? "")
    .join("\n");
  const reasoning = content
    .filter((part) => part.type === "reasoning")
    .map((part) => {
      const value = part.reasoning as Record<string, unknown> | undefined;
      return typeof value?.["text"] === "string" ? value["text"] : "";
    })
    .join("\n");
  const actions: NormalizedAction[] = (record.step.actions ?? []).map((action) => {
    const outputText = (action.output ?? [])
      .map((part) => part.text ?? textFromData(part.data) ?? "")
      .filter(Boolean)
      .join("\n");
    const canonical = action.canonical as Record<string, unknown> | undefined;
    const filled = fillAction(
      {
        actionId: action.action_id,
        name: action.name ?? "unknown",
        arguments: (action.arguments as Record<string, unknown>) ?? {},
        outputText,
        errored: action.errored ?? Boolean(action.error),
        canonicalType: typeof canonical?.["type"] === "string" ? canonical["type"] : undefined,
        exitCode:
          typeof (canonical?.["shell_command"] as Record<string, unknown> | undefined)?.["exit_code"] ===
          "number"
            ? ((canonical?.["shell_command"] as Record<string, unknown>)["exit_code"] as number)
            : undefined,
        childTrajectoryId:
          typeof (canonical?.["subagent"] as Record<string, unknown> | undefined)?.["trajectory_id"] ===
          "string"
            ? ((canonical?.["subagent"] as Record<string, unknown>)["trajectory_id"] as string)
            : undefined,
        command:
          typeof (canonical?.["shell_command"] as Record<string, unknown> | undefined)?.["command"] ===
          "string"
            ? ((canonical?.["shell_command"] as Record<string, unknown>)["command"] as string)
            : commandFromArgs((action.arguments as Record<string, unknown>) ?? {}),
        path: canonicalPath(canonical, (action.arguments as Record<string, unknown>) ?? {}),
      },
      cwd,
    );
    return filled;
  });
  const compaction = record.step.compaction as Record<string, unknown> | undefined;
  return {
    stepId: record.step.step_id ?? 0,
    source: record.step.source,
    text,
    reasoning: reasoning || undefined,
    actions,
    metrics: metricsFromAtif(record.step.metrics as Record<string, unknown> | undefined),
    compaction: compaction
      ? {
          trigger: typeof compaction["trigger"] === "string" ? compaction["trigger"] : undefined,
          summary: typeof compaction["summary"] === "string" ? compaction["summary"] : undefined,
          tokensBefore:
            typeof compaction["tokens_before"] === "number" ? compaction["tokens_before"] : undefined,
          tokensAfter:
            typeof compaction["tokens_after"] === "number" ? compaction["tokens_after"] : undefined,
        }
      : undefined,
    stopReason: record.step.stop_reason,
    startTime: record.step.start_time,
    endTime: record.step.end_time,
    eventIds: record.step.event_ids ? [...record.step.event_ids] : undefined,
    originalTrajectoryId: record.step.original_trajectory_id,
    originalTrajectoryReason: record.step.original_trajectory_reason,
    model:
      typeof (record.step.model as Record<string, unknown> | undefined)?.["name"] === "string"
        ? String((record.step.model as Record<string, unknown>)["name"])
        : undefined,
    branchSummary: branchSummaryFromAtif(record.step.extensions as Record<string, unknown> | undefined),
  };
}

function branchSummaryFromAtif(
  extensions: Record<string, unknown> | undefined,
): NormalizedStep["branchSummary"] {
  const pi = extensions?.["io.tracekit.pi"] as Record<string, unknown> | undefined;
  const summary = pi?.["branch_summary"] as Record<string, unknown> | undefined;
  if (!summary) return undefined;
  return {
    summary: typeof summary["summary"] === "string" ? summary["summary"] : undefined,
    fromId: typeof summary["fromId"] === "string" ? summary["fromId"] : undefined,
  };
}

function canonicalPath(
  canonical: Record<string, unknown> | undefined,
  args: Record<string, unknown>,
): string | undefined {
  const fileWrite = canonical?.["file_write"] as Record<string, unknown> | undefined;
  if (typeof fileWrite?.["path"] === "string") return fileWrite["path"];
  const fileRead = canonical?.["file_read"] as Record<string, unknown> | undefined;
  if (typeof fileRead?.["path"] === "string") return fileRead["path"];
  const multi = canonical?.["multi"] as Record<string, unknown> | undefined;
  const first = Array.isArray(multi?.["actions"]) ? (multi?.["actions"] as Array<Record<string, unknown>>)[0] : undefined;
  if (first) return canonicalPath(first, args);
  for (const key of ["path", "file_path", "notebook_path"]) {
    if (typeof args[key] === "string") return args[key] as string;
  }
  return undefined;
}

function textFromData(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  try {
    return JSON.stringify(data);
  } catch {
    return undefined;
  }
}

function metricsFromAtif(metrics: Record<string, unknown> | undefined): Metrics | undefined {
  if (!metrics) return undefined;
  return {
    inputTokens: num(metrics["input_tokens"]),
    outputTokens: num(metrics["output_tokens"]),
    cacheReadTokens: num(metrics["cache_read_tokens"]),
    cacheWriteTokens: num(metrics["cache_write_tokens"]),
    reasoningTokens: num(metrics["reasoning_tokens"]),
    costUsd: num(metrics["cost_usd"]),
    costSource: typeof metrics["cost_source"] === "string" ? metrics["cost_source"] : undefined,
  };
}

function num(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function sessionExtension(
  extensions: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!extensions) return undefined;
  for (const namespace of TRACEKIT_SESSION_NAMESPACE_ALIASES) {
    const value = extensions[namespace];
    if (value && typeof value === "object") return value as Record<string, unknown>;
  }
  const current = extensions[TRACEKIT_SESSION_NAMESPACE];
  return current && typeof current === "object" ? (current as Record<string, unknown>) : undefined;
}

export function inferHarness(value: unknown): HarnessName | undefined {
  if (
    value === "claude-code" ||
    value === "codex-cli" ||
    value === "pi" ||
    value === "cursor" ||
    value === "devin" ||
    value === "unknown"
  ) {
    return value;
  }
  if (value === "codex") return "codex-cli";
  if (typeof value !== "string") return undefined;
  const lower = value.toLowerCase();
  if (lower === "claude-code" || lower === "claude" || lower.startsWith("claude-")) return "claude-code";
  if (lower === "codex-cli" || lower === "codex" || lower.startsWith("codex-")) return "codex-cli";
  if (lower === "pi") return "pi";
  if (lower === "cursor" || lower.startsWith("cursor-") || lower === "composer") return "cursor";
  if (lower === "devin" || lower.startsWith("devin-")) return "devin";
  return undefined;
}

function sniffDocumentType(text: string): "events" | "trajectories" | undefined {
  const first = text.split(/\r?\n/).find((line) => line.trim() !== "");
  if (!first) return undefined;
  try {
    const parsed = JSON.parse(first) as { type?: string; meta?: { document_type?: string } };
    if (parsed.type === "meta" && (parsed.meta?.document_type === "events" || parsed.meta?.document_type === "trajectories")) {
      return parsed.meta.document_type;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export { parseMcpName };
