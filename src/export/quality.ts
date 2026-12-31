import { isEditAction, isVerificationCommand } from "../model/helpers";
import type { Finding, NormalizedSession, NormalizedTrajectory } from "../model/types";

/**
 * Deterministic quality scores in \[0, 1\]. Documented in spec/evals/QUALITY.md.
 *
 * SFT / trajectory score:
 *   0.25 * completed
 *   0.20 * no_high_or_critical
 *   0.15 * (1 - min(1, finding_count / 5))
 *   0.15 * verification_after_writes
 *   0.10 * has_user_and_agent
 *   0.10 * nonempty_completion
 *   0.05 * provenance_complete
 *
 * DPO pair score:
 *   0.30 * clamp(chosen_score - rejected_score, 0, 1)
 *   0.20 * chosen_clean
 *   0.15 * rejected_failed
 *   0.15 * shared_task_and_context
 *   0.10 * both_continuations_nonempty
 *   0.10 * fork_or_recovery_provenance
 */
export const QUALITY_WEIGHTS = {
  sft: {
    completed: 0.25,
    noHighOrCritical: 0.2,
    findingPenalty: 0.15,
    verification: 0.15,
    dialogue: 0.1,
    completion: 0.1,
    provenance: 0.05,
  },
  dpo: {
    margin: 0.3,
    chosenClean: 0.2,
    rejectedFailed: 0.15,
    sharedContext: 0.15,
    nonempty: 0.1,
    provenance: 0.1,
  },
} as const;

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function roundQuality(value: number): number {
  return Math.round(clamp01(value) * 1000) / 1000;
}

export function trajectoryFindings(findings: Finding[], trajectoryId: string): Finding[] {
  return findings.filter((finding) => finding.trajectoryId === trajectoryId);
}

export function scoreTrajectory(
  session: NormalizedSession,
  trajectory: NormalizedTrajectory,
  findings: Finding[],
): number {
  const local = trajectoryFindings(findings, trajectory.trajectoryId);
  const completed = trajectory.status === "completed" || trajectory.status === undefined ? 1 : trajectory.status === "cancelled" ? 0 : 0.5;
  const high = local.some((finding) => finding.severity === "high" || finding.severity === "critical") ? 0 : 1;
  const findingPenalty = 1 - Math.min(1, local.length / 5);
  const writes = trajectory.steps.some((step) => step.actions.some((action) => isEditAction(action) && !action.errored));
  const verified = trajectory.steps.some((step) =>
    step.actions.some((action) => action.command && isVerificationCommand(action.command) && !action.errored),
  );
  const verification = writes ? (verified ? 1 : 0) : 1;
  const dialogue =
    trajectory.steps.some((step) => step.source === "user") && trajectory.steps.some((step) => step.source === "agent")
      ? 1
      : 0;
  const completion = trajectory.steps.some(
    (step) => step.source === "agent" && (step.text.trim().length > 0 || step.actions.length > 0),
  )
    ? 1
    : 0;
  const provenance = session.sessionId && trajectory.trajectoryId && session.harness ? 1 : 0;
  const weights = QUALITY_WEIGHTS.sft;
  return roundQuality(
    weights.completed * completed +
      weights.noHighOrCritical * high +
      weights.findingPenalty * findingPenalty +
      weights.verification * verification +
      weights.dialogue * dialogue +
      weights.completion * completion +
      weights.provenance * provenance,
  );
}

export function scoreDpoPair(input: {
  chosenScore: number;
  rejectedScore: number;
  chosenClean: boolean;
  rejectedFailed: boolean;
  sharedContext: boolean;
  nonempty: boolean;
  structuredProvenance: boolean;
}): number {
  const weights = QUALITY_WEIGHTS.dpo;
  return roundQuality(
    weights.margin * clamp01(input.chosenScore - input.rejectedScore) +
      weights.chosenClean * (input.chosenClean ? 1 : 0) +
      weights.rejectedFailed * (input.rejectedFailed ? 1 : 0) +
      weights.sharedContext * (input.sharedContext ? 1 : 0) +
      weights.nonempty * (input.nonempty ? 1 : 0) +
      weights.provenance * (input.structuredProvenance ? 1 : 0),
  );
}

export function isSuccessfulTrajectory(
  trajectory: NormalizedTrajectory,
  findings: Finding[],
): boolean {
  const local = trajectoryFindings(findings, trajectory.trajectoryId);
  if (trajectory.status === "cancelled" || trajectory.status === "failed") return false;
  if (local.some((finding) => finding.severity === "high" || finding.severity === "critical")) return false;
  return local.length === 0 || scoreTrajectory({ sessionId: trajectory.sessionId, harness: trajectory.harness, sourcePath: trajectory.sourcePath, trajectories: [trajectory] }, trajectory, findings) >= 0.7;
}

export function isFailingTrajectory(trajectory: NormalizedTrajectory, findings: Finding[]): boolean {
  if (trajectory.status === "cancelled" || trajectory.status === "failed") return true;
  return trajectoryFindings(findings, trajectory.trajectoryId).length > 0;
}

export function recoveredAfterFailure(trajectory: NormalizedTrajectory, findings: Finding[]): boolean {
  const local = trajectoryFindings(findings, trajectory.trajectoryId);
  if (local.length === 0) return false;
  if (trajectory.status === "cancelled" || trajectory.status === "failed") return false;
  const lastFailure = Math.max(...local.flatMap((finding) => finding.stepIds));
  return trajectory.steps.some((step) => {
    if (step.stepId <= lastFailure || step.source !== "agent") return false;
    return step.actions.some(
      (action) =>
        !action.errored &&
        (isEditAction(action) || Boolean(action.command && isVerificationCommand(action.command))),
    );
  });
}
