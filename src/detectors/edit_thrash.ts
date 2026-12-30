import { actionPath, findingId, isEditAction } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";

export function detectEditThrash(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    const byPath = new Map<string, { stepIds: number[]; actionIds: string[] }>();
    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        if (!isEditAction(action)) continue;
        const path = actionPath(action);
        if (!path) continue;
        const bucket = byPath.get(path) ?? { stepIds: [], actionIds: [] };
        bucket.stepIds.push(step.stepId);
        bucket.actionIds.push(action.actionId);
        byPath.set(path, bucket);
      }
    }
    for (const [path, bucket] of byPath) {
      if (bucket.stepIds.length < 3) continue;
      findings.push({
        id: findingId("edit_thrash", trajectory.trajectoryId, bucket.stepIds, path),
        detector: "edit_thrash",
        severity: bucket.stepIds.length >= 5 ? "high" : "medium",
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepIds: bucket.stepIds,
        actionIds: bucket.actionIds,
        evidence: `File ${path} was edited ${bucket.stepIds.length} times`,
        clusterKey: path,
        details: { path, edits: bucket.stepIds.length },
      });
    }
  }
  return findings;
}

export const editThrashDetector: Detector = {
  id: "edit_thrash",
  detect: detectEditThrash,
};
