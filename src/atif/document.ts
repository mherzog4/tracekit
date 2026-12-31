import { canonicalOverlay } from "../adapters/canonical-fill";
import type { Finding, Metrics, NormalizedSession, NormalizedTrajectory } from "../model/types";
import {
  ATIF_DOCUMENT_TYPE_TRAJECTORIES,
  ATIF_SCHEMA_VERSION,
  TRACEKIT_FAILURES_NAMESPACE,
  TRACEKIT_SESSION_NAMESPACE,
} from "./constants";

export function sessionToAtifJsonl(
  session: NormalizedSession,
  findings: Finding[] = [],
  createTime = new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
): string {
  return sessionsToAtifJsonl([{ session, findings }], createTime);
}

export function sessionsToAtifJsonl(
  entries: Array<{ session: NormalizedSession; findings?: Finding[] }>,
  createTime = new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
): string {
  const records: unknown[] = [];
  const manifestSessions: unknown[] = [];
  const manifestTrajectories: unknown[] = [];

  for (const entry of entries) {
    const trajectories = orderTrajectories(entry.session.trajectories);
    manifestSessions.push({
      type: "session",
      session_id: entry.session.sessionId,
      session: {
        start_time: trajectories[0]?.startTime,
        end_time: trajectories[trajectories.length - 1]?.endTime,
      },
    });
    for (const trajectory of trajectories) {
      manifestTrajectories.push({
        type: "trajectory",
        session_id: entry.session.sessionId,
        trajectory_id: trajectory.trajectoryId,
        trajectory: {
          agent: {
            name: trajectory.agentName ?? entry.session.harness,
            ...(trajectory.model ? { model: { name: trajectory.model } } : {}),
          },
          status: trajectory.status,
          step_count: trajectory.steps.length,
          first_step_id: trajectory.steps[0]?.stepId ?? 1,
          start_time: trajectory.startTime,
          end_time: trajectory.endTime,
        },
      });
    }
  }

  records.push({
    type: "meta",
    meta: {
      schema_version: ATIF_SCHEMA_VERSION,
      document_type: ATIF_DOCUMENT_TYPE_TRAJECTORIES,
      create_time: createTime,
      manifest: {
        sessions: manifestSessions,
        trajectories: manifestTrajectories,
      },
    },
  });

  for (const entry of entries) {
    const session = entry.session;
    const findings = entry.findings ?? [];
    const trajectories = orderTrajectories(session.trajectories);
    records.push({
      type: "session",
      session_id: session.sessionId,
      session: {
        start_time: trajectories[0]?.startTime,
        end_time: trajectories[trajectories.length - 1]?.endTime,
        extensions: {
          [TRACEKIT_SESSION_NAMESPACE]: {
            harness: session.harness,
            source_path: session.sourcePath,
            cwd: session.cwd,
          },
        },
      },
    });

    for (const trajectory of trajectories) {
      records.push(trajectoryRecord(session, trajectory, trajectories));
      for (const step of trajectory.steps) {
        records.push({
          type: "step",
          session_id: session.sessionId,
          trajectory_id: trajectory.trajectoryId,
          step: stepRecord(step, trajectory),
        });
      }
    }

    if (findings.length > 0) {
      records.push({
        type: "extension",
        session_id: session.sessionId,
        extension: {
          namespace: TRACEKIT_FAILURES_NAMESPACE,
          data: {
            findings: findings.map((finding) => ({
              id: finding.id,
              detector: finding.detector,
              severity: finding.severity,
              trajectory_id: finding.trajectoryId,
              step_ids: finding.stepIds,
              action_ids: finding.actionIds,
              evidence: finding.evidence,
              cluster_key: finding.clusterKey,
              details: finding.details,
            })),
          },
        },
      });
    }
  }

  return records.map((record) => JSON.stringify(record)).join("\n") + "\n";
}

function trajectoryRecord(
  session: NormalizedSession,
  trajectory: NormalizedTrajectory,
  all: NormalizedTrajectory[],
): unknown {
  const ancestors = ancestorIds(trajectory, all);
  const children =
    trajectory.childTrajectoryIds ??
    all.filter((item) => item.parentTrajectoryId === trajectory.trajectoryId).map((item) => item.trajectoryId);
  return {
    type: "trajectory",
    session_id: session.sessionId,
    trajectory_id: trajectory.trajectoryId,
    trajectory: {
      ...(trajectory.parentTrajectoryId
        ? { parent_trajectory_id: trajectory.parentTrajectoryId }
        : {}),
      ...(trajectory.parentReason ? { parent_reason: trajectory.parentReason } : {}),
      ...(trajectory.parentStepId !== undefined ? { parent_step_id: trajectory.parentStepId } : {}),
      ...(trajectory.parentStepsExcluded !== undefined
        ? { parent_steps_excluded: trajectory.parentStepsExcluded }
        : {}),
      ancestor_trajectory_ids: ancestors,
      child_trajectory_ids: children,
      trajectory_depth: ancestors.length,
      status: trajectory.status ?? "completed",
      start_time: trajectory.startTime,
      end_time: trajectory.endTime,
      agent: {
        name: trajectory.agentName ?? session.harness,
        ...(trajectory.model ? { model: { name: trajectory.model } } : {}),
      },
      environments: trajectory.cwd ? [{ cwd: trajectory.cwd }] : undefined,
      step_count: trajectory.steps.length,
      first_step_id: trajectory.steps[0]?.stepId ?? (trajectory.steps.length === 0 ? undefined : 1),
      final_metrics: rollup(trajectory),
    },
  };
}

function stepRecord(
  step: NormalizedTrajectory["steps"][number],
  trajectory: NormalizedTrajectory,
): unknown {
  const content: unknown[] = [];
  if (step.reasoning) {
    content.push({ type: "reasoning", reasoning: { text: step.reasoning } });
  }
  if (step.text) {
    content.push({ type: "text", text: step.text });
  }
  for (const action of step.actions) {
    content.push({ type: "action", action_id: action.actionId });
  }
  return {
    step_id: step.stepId,
    ...(step.eventIds ? { event_ids: step.eventIds } : {}),
    ...(step.originalTrajectoryId ? { original_trajectory_id: step.originalTrajectoryId } : {}),
    ...(step.originalTrajectoryReason
      ? { original_trajectory_reason: step.originalTrajectoryReason }
      : {}),
    source: step.source,
    start_time: step.startTime,
    end_time: step.endTime,
    ...(content.length > 0 ? { content } : {}),
    ...(step.actions.length > 0
      ? {
          actions: step.actions.map((action) => ({
            action_id: action.actionId,
            type: "tool",
            name: action.name,
            arguments: action.arguments,
            errored: action.errored,
            ...(action.outputText
              ? { output: [{ type: "text", text: action.outputText }] }
              : {}),
            ...(canonicalOverlay(action, trajectory.cwd)
              ? { canonical: canonicalOverlay(action, trajectory.cwd) }
              : {}),
          })),
        }
      : {}),
    ...(step.compaction
      ? {
          compaction: {
            trigger: step.compaction.trigger,
            summary: step.compaction.summary,
            tokens_before: step.compaction.tokensBefore,
            tokens_after: step.compaction.tokensAfter,
          },
        }
      : {}),
    ...(step.model ? { model: { name: step.model } } : {}),
    ...(step.branchSummary
      ? {
          extensions: {
            "io.tracekit.pi": {
              branch_summary: step.branchSummary,
            },
          },
        }
      : {}),
    ...(step.stopReason ? { stop_reason: step.stopReason } : {}),
    ...(step.metrics ? { metrics: metricsToAtif(step.metrics) } : {}),
  };
}

function metricsToAtif(metrics: Metrics): Record<string, unknown> {
  return {
    ...(metrics.inputTokens !== undefined ? { input_tokens: metrics.inputTokens } : {}),
    ...(metrics.outputTokens !== undefined ? { output_tokens: metrics.outputTokens } : {}),
    ...(metrics.cacheReadTokens !== undefined ? { cache_read_tokens: metrics.cacheReadTokens } : {}),
    ...(metrics.cacheWriteTokens !== undefined
      ? { cache_write_tokens: metrics.cacheWriteTokens }
      : {}),
    ...(metrics.reasoningTokens !== undefined ? { reasoning_tokens: metrics.reasoningTokens } : {}),
    ...(metrics.costUsd !== undefined ? { cost_usd: metrics.costUsd } : {}),
    ...(metrics.costSource ? { cost_source: metrics.costSource } : {}),
  };
}

function rollup(trajectory: NormalizedTrajectory): Record<string, unknown> {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let reasoning = 0;
  let cost = 0;
  let hasCost = true;
  let llm = 0;
  for (const step of trajectory.steps) {
    if (step.source === "agent") llm += 1;
    if (!step.metrics) {
      if (step.source === "agent") hasCost = false;
      continue;
    }
    input += step.metrics.inputTokens ?? 0;
    output += step.metrics.outputTokens ?? 0;
    cacheRead += step.metrics.cacheReadTokens ?? 0;
    cacheWrite += step.metrics.cacheWriteTokens ?? 0;
    reasoning += step.metrics.reasoningTokens ?? 0;
    if (step.metrics.costUsd === undefined) hasCost = false;
    else cost += step.metrics.costUsd;
  }
  return {
    total_input_tokens: input,
    total_output_tokens: output,
    total_cache_read_tokens: cacheRead,
    total_cache_write_tokens: cacheWrite,
    total_reasoning_tokens: reasoning,
    total_steps: trajectory.steps.length,
    total_llm_calls: llm,
    ...(hasCost && llm > 0 ? { total_cost_usd: cost, cost_source: "reported" } : {}),
  };
}

function ancestorIds(trajectory: NormalizedTrajectory, all: NormalizedTrajectory[]): string[] {
  const ids: string[] = [];
  let current = trajectory.parentTrajectoryId;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    ids.unshift(current);
    current = all.find((item) => item.trajectoryId === current)?.parentTrajectoryId;
  }
  return ids;
}

function orderTrajectories(trajectories: NormalizedTrajectory[]): NormalizedTrajectory[] {
  const roots = trajectories.filter((item) => !item.parentTrajectoryId);
  const out: NormalizedTrajectory[] = [];
  const visit = (trajectory: NormalizedTrajectory) => {
    out.push(trajectory);
    for (const child of trajectories.filter((item) => item.parentTrajectoryId === trajectory.trajectoryId)) {
      visit(child);
    }
  };
  for (const root of roots) visit(root);
  for (const trajectory of trajectories) {
    if (!out.includes(trajectory)) out.push(trajectory);
  }
  return out;
}
