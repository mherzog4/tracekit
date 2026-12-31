import { TRACEKIT_SESSION_NAMESPACE } from "./constants";
import type { AtifRecord } from "./schema";
import { validateAtifJsonl } from "./validator";
import type {
  HarnessName,
  Metrics,
  NormalizedAction,
  NormalizedSession,
  NormalizedStep,
  NormalizedTrajectory,
} from "../model/types";

import { fillAction } from "../adapters/canonical-fill";

export function sessionsFromAtifJsonl(text: string, sourcePath = "memory"): NormalizedSession[] {
  const validated = validateAtifJsonl(text, { strict: true });
  if (!validated.ok) {
    const first = validated.issues[0];
    throw new Error(
      `invalid ATIF document${first ? ` at line ${first.line}: ${first.message}` : ""}`,
    );
  }
  if (validated.documentType === "events") {
    throw new Error(
      "ATIF events documents are not supported for report/export in v1; consolidate to a trajectories document first",
    );
  }
  return sessionsFromRecords(validated.records, sourcePath);
}

export function sessionsFromRecords(records: AtifRecord[], sourcePath: string): NormalizedSession[] {
  const sessions = new Map<string, NormalizedSession>();
  const trajectories = new Map<string, NormalizedTrajectory>();

  for (const record of records) {
    if (record.type === "session") {
      const ext = record.session.extensions?.[TRACEKIT_SESSION_NAMESPACE] as
        | Record<string, unknown>
        | undefined;
      const harness = asHarness(ext?.["harness"]) ?? "claude-code";
      sessions.set(record.session_id, {
        sessionId: record.session_id,
        harness,
        cwd: typeof ext?.["cwd"] === "string" ? ext["cwd"] : undefined,
        sourcePath: typeof ext?.["source_path"] === "string" ? ext["source_path"] : sourcePath,
        trajectories: [],
      });
    }
    if (record.type === "trajectory") {
      const sessionId = record.session_id ?? record.trajectory_id;
      if (!sessions.has(sessionId)) {
        sessions.set(sessionId, {
          sessionId,
          harness: asHarness(record.trajectory.agent?.name) ?? "claude-code",
          sourcePath,
          trajectories: [],
        });
      }
      const session = sessions.get(sessionId)!;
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
    }
    if (record.type === "step") {
      const trajectory = trajectories.get(record.trajectory_id);
      if (!trajectory) continue;
      trajectory.steps.push(stepFromAtif(record, trajectory.cwd));
    }
  }

  return [...sessions.values()];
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
      .map((part) => part.text ?? "")
      .join("\n");
    const canonical = action.canonical as Record<string, unknown> | undefined;
    return fillAction(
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
      },
      cwd,
    );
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

function asHarness(value: unknown): HarnessName | undefined {
  if (value === "claude-code" || value === "codex-cli" || value === "pi") return value;
  if (value === "claude-code" || value === "codex") return value === "codex" ? "codex-cli" : "claude-code";
  return undefined;
}
