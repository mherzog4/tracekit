import { findingId } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";

const BAILOUT =
  /\b(stop|cancel|abort|never ?mind|forget it|give up|ctrl-?c|interrupt(?:ed)?|that's enough|quit)\b/i;

export function detectHumanBailout(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    if (trajectory.parentReason === "subagent") continue;
    if (trajectory.status === "cancelled") {
      const last = trajectory.steps[trajectory.steps.length - 1];
      findings.push({
        id: findingId("human_bailout", trajectory.trajectoryId, last ? [last.stepId] : [], "cancelled"),
        detector: "human_bailout",
        severity: "medium",
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepIds: last ? [last.stepId] : [],
        evidence: "Trajectory status is cancelled",
        clusterKey: "cancelled",
      });
    }
    const userSteps = trajectory.steps.filter((step) => step.source === "user");
    const lastUser = userSteps[userSteps.length - 1];
    if (lastUser && BAILOUT.test(lastUser.text)) {
      findings.push({
        id: findingId("human_bailout", trajectory.trajectoryId, [lastUser.stepId], "user-bailout"),
        detector: "human_bailout",
        severity: "high",
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepIds: [lastUser.stepId],
        evidence: `User bailout message: ${lastUser.text.slice(0, 160)}`,
        clusterKey: "user-bailout",
      });
    }
  }
  return findings;
}

export const humanBailoutDetector: Detector = {
  id: "human_bailout",
  detect: detectHumanBailout,
};
