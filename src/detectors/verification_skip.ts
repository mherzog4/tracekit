import { findingId } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";
import { isEditAction, isVerificationAction } from "./pure";

export function detectVerificationSkip(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    if (trajectory.parentReason === "subagent") continue;
    let lastEditStep: number | undefined;
    let verifiedAfterEdit = false;
    const editSteps: number[] = [];
    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        if (isEditAction(action)) {
          lastEditStep = step.stepId;
          editSteps.push(step.stepId);
          verifiedAfterEdit = false;
          continue;
        }
        if (lastEditStep !== undefined && isVerificationAction(action)) {
          verifiedAfterEdit = true;
        }
      }
    }
    const completed =
      trajectory.status === "completed" ||
      trajectory.steps[trajectory.steps.length - 1]?.stopReason === "completed";
    if (lastEditStep !== undefined && !verifiedAfterEdit && completed) {
      findings.push({
        id: findingId("verification_skip", trajectory.trajectoryId, editSteps, "no-verification"),
        detector: "verification_skip",
        severity: "medium",
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepIds: editSteps,
        evidence: "Trajectory completed after file edits without a subsequent test, lint, or typecheck command",
        clusterKey: "no-verification",
      });
    }
  }
  return findings;
}

export const verificationSkipDetector: Detector = {
  id: "verification_skip",
  detect: detectVerificationSkip,
};
