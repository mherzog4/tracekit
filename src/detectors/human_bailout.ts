import { findingId } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";

const EXPLICIT_ABORT =
  /^(?:please\s+)?(?:stop|abort|cancel|quit)(?:\s+(?:it|this|now|please))?[.!?]*$/i;
const BAILOUT_PHRASE =
  /\b(?:never ?mind|forget it|give up|i give up|that's enough|this is going nowhere|stop wasting|please stop|abort the (?:run|session|task)|cancel the (?:run|session|task)|interrupt(?:ed)? the (?:run|session))\b/i;
const INSTRUCTIONAL_STOP =
  /\b(?:don't|do not|never)\s+stop\b|\b(?:stop|cancel|abort)\s+(?:the\s+)?(?:server|process|container|service|watcher|compose|docker|job|worker|build)\b/i;
const NEW_TASK =
  /\b(?:instead|try|fix|add|implement|write|run|please (?:fix|add|update)|continue|keep going)\b/i;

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
    if (lastUser && isBailoutMessage(lastUser.text)) {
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

export function isBailoutMessage(text: string): boolean {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!trimmed) return false;
  if (INSTRUCTIONAL_STOP.test(trimmed)) return false;
  if (EXPLICIT_ABORT.test(trimmed)) return true;
  if (BAILOUT_PHRASE.test(trimmed)) {
    const words = trimmed.split(" ").length;
    if (words > 24 && NEW_TASK.test(trimmed)) return false;
    return true;
  }
  return false;
}

export const humanBailoutDetector: Detector = {
  id: "human_bailout",
  detect: detectHumanBailout,
};
