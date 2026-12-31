import { runDetectors } from "../detectors/index";
import type { Finding, NormalizedSession, NormalizedTrajectory } from "../model/types";
import { dedupExamples } from "./dedup";
import { checksForFailure, expectedOutcome, isGradable } from "./checks";
import {
  collectHints,
  firstUserText,
  messageNearText,
  prefixSteps,
  reconstructedFiles,
  rootTrajectory,
  stepsToMessages,
  trajectoryById,
} from "./messages";
import { scoreTrajectory } from "./quality";
import { EVAL_SCHEMA_VERSION, type EvalCase, type ExportProvenance } from "./types";

export function sessionsToEvalCases(
  sessions: NormalizedSession[],
  findingsFor: (session: NormalizedSession) => Finding[] = runDetectors,
  selectFinding?: (finding: Finding, session: NormalizedSession) => boolean,
): EvalCase[] {
  const cases: EvalCase[] = [];
  for (const session of sessions) {
    const findings = findingsFor(session);
    const selected = selectFinding ? findings.filter((finding) => selectFinding(finding, session)) : findings;
    if (selected.length === 0) {
      if (selectFinding) continue;
      const root = rootTrajectory(session);
      if (root) cases.push(successCase(session, root, findings));
      continue;
    }
    for (const finding of selected) {
      const trajectory = trajectoryById(session, finding.trajectoryId) ?? rootTrajectory(session);
      if (!trajectory) continue;
      cases.push(failureCase(session, trajectory, finding, findings));
    }
  }
  return dedupExamples(cases, {
    exactKey: (row) => ({
      instruction: row.instruction,
      failure: row.failure,
      messages: row.messages,
      checks: row.expected.checks,
    }),
    nearText: (row) =>
      [row.instruction, row.failure?.detector ?? "", row.failure?.evidence ?? "", messageNearText(row.messages)].join("\n"),
    quality: (row) => row.quality,
    id: (row) => row.id,
  });
}

export function sessionsToEvalJsonl(
  sessions: NormalizedSession[],
  findingsFor: (session: NormalizedSession) => Finding[] = runDetectors,
): string {
  return toJsonl(sessionsToEvalCases(sessions, findingsFor));
}

export function toJsonl(rows: unknown[]): string {
  return rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
}

function failureCase(
  session: NormalizedSession,
  trajectory: NormalizedTrajectory,
  finding: Finding,
  findings: Finding[],
): EvalCase {
  const failureStepId = Math.min(...finding.stepIds);
  const preceding = [...ancestorPrefix(session, trajectory), ...prefixSteps(trajectory, failureStepId)];
  const failureSteps = trajectory.steps.filter((step) => finding.stepIds.includes(step.stepId));
  const recovered = recoveredSibling(session, trajectory, findings);
  const checks = checksForFailure(finding, trajectory, recovered, session.cwd ?? trajectory.cwd);
  const instruction = firstUserText(rootTrajectory(session) ?? trajectory);
  return {
    schema_version: EVAL_SCHEMA_VERSION,
    id: `eval:${finding.id}`,
    kind: "failure",
    session_id: session.sessionId,
    trajectory_id: trajectory.trajectoryId,
    harness: session.harness,
    cwd: session.cwd ?? trajectory.cwd,
    instruction,
    failure: {
      detector: finding.detector,
      severity: finding.severity,
      trajectory_id: finding.trajectoryId,
      step_ids: finding.stepIds,
      evidence: finding.evidence,
      cluster_key: finding.clusterKey,
    },
    context: {
      preceding_steps: stepsToMessages(preceding),
      failure_step: stepsToMessages(failureSteps),
    },
    environment: {
      cwd: session.cwd ?? trajectory.cwd,
      hints: {
        cwd: session.cwd ?? trajectory.cwd,
        ...collectHints(trajectory),
      },
    },
    expected: {
      outcome: expectedOutcome(finding, checks),
      checks,
      gradable: isGradable(checks),
    },
    messages: stepsToMessages([...ancestorPrefix(session, trajectory), ...trajectory.steps]),
    quality: scoreTrajectory(session, recovered ?? trajectory, findings),
    provenance: provenanceFor(session, trajectory),
  };
}

function successCase(session: NormalizedSession, trajectory: NormalizedTrajectory, findings: Finding[]): EvalCase {
  const files = reconstructedFiles([trajectory], session.cwd ?? trajectory.cwd);
  const checks = [...files.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([path, text]) => ({
      id: `file_equals:${path}`,
      kind: "file_equals" as const,
      path,
      text,
    }));
  return {
    schema_version: EVAL_SCHEMA_VERSION,
    id: `eval:${session.sessionId}:${trajectory.trajectoryId}:success`,
    kind: "success",
    session_id: session.sessionId,
    trajectory_id: trajectory.trajectoryId,
    harness: session.harness,
    cwd: session.cwd ?? trajectory.cwd,
    instruction: firstUserText(trajectory),
    context: {
      preceding_steps: stepsToMessages(trajectory.steps.filter((step) => step.source === "user").slice(0, 1)),
    },
    environment: {
      cwd: session.cwd ?? trajectory.cwd,
      hints: {
        cwd: session.cwd ?? trajectory.cwd,
        ...collectHints(trajectory),
      },
    },
    expected: {
      outcome: expectedOutcome(undefined, checks),
      checks,
      gradable: isGradable(checks),
    },
    messages: stepsToMessages(trajectory.steps),
    quality: scoreTrajectory(session, trajectory, findings),
    provenance: provenanceFor(session, trajectory),
  };
}

function ancestorPrefix(session: NormalizedSession, trajectory: NormalizedTrajectory) {
  if (!trajectory.parentTrajectoryId || !trajectory.parentStepsExcluded) return [];
  const parent = trajectoryById(session, trajectory.parentTrajectoryId);
  if (!parent) return [];
  const until = trajectory.parentStepId ?? parent.steps.length;
  return parent.steps.filter((step) => step.stepId <= until);
}

function recoveredSibling(
  session: NormalizedSession,
  failed: NormalizedTrajectory,
  findings: Finding[],
): NormalizedTrajectory | undefined {
  const related = session.trajectories.filter((trajectory) => isForkRecovery(failed, trajectory));
  return related.find((trajectory) => {
    const local = findings.filter((finding) => finding.trajectoryId === trajectory.trajectoryId);
    return local.length === 0 && reconstructedFiles([trajectory], session.cwd ?? trajectory.cwd).size > 0;
  });
}

function isForkRecovery(failed: NormalizedTrajectory, candidate: NormalizedTrajectory): boolean {
  if (candidate.trajectoryId === failed.trajectoryId) return false;
  if (candidate.parentReason === "subagent" || failed.parentReason === "subagent") return false;
  if (failed.parentReason === "fork" && failed.parentTrajectoryId === candidate.trajectoryId) return true;
  if (candidate.parentReason === "fork" && candidate.parentTrajectoryId === failed.trajectoryId) return true;
  return (
    failed.parentReason === "fork" &&
    candidate.parentReason === "fork" &&
    Boolean(failed.parentTrajectoryId) &&
    failed.parentTrajectoryId === candidate.parentTrajectoryId
  );
}

function provenanceFor(session: NormalizedSession, trajectory: NormalizedTrajectory): ExportProvenance {
  const provenance: ExportProvenance = {
    session_id: session.sessionId,
    trajectory_id: trajectory.trajectoryId,
    harness: session.harness,
    source_path: session.sourcePath,
  };
  if (trajectory.parentTrajectoryId) provenance.parent_trajectory_id = trajectory.parentTrajectoryId;
  if (trajectory.parentReason) provenance.parent_reason = trajectory.parentReason;
  return provenance;
}
