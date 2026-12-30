import { findingId } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";

const SUBAGENT_TOOLS = new Set(["task", "agent", "spawn_agent", "subagent"]);

export function detectSubagentOrphan(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  const byId = new Map(session.trajectories.map((trajectory) => [trajectory.trajectoryId, trajectory]));

  for (const trajectory of session.trajectories) {
    if (trajectory.parentReason === "subagent") {
      if (!trajectory.parentTrajectoryId || !byId.has(trajectory.parentTrajectoryId)) {
        findings.push({
          id: findingId("subagent_orphan", trajectory.trajectoryId, [], "missing-parent"),
          detector: "subagent_orphan",
          severity: "high",
          sessionId: session.sessionId,
          trajectoryId: trajectory.trajectoryId,
          stepIds: [],
          evidence: `Subagent trajectory ${trajectory.trajectoryId} has no parent trajectory in this session`,
          clusterKey: "missing-parent",
        });
      }
    }

    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        const isSpawn =
          action.canonicalType === "subagent" || SUBAGENT_TOOLS.has(action.name.toLowerCase());
        if (!isSpawn) continue;
        const childId = action.childTrajectoryId;
        const child =
          (childId && (byId.get(childId) || findChild(session, childId))) ||
          session.trajectories.find(
            (item) =>
              item.parentTrajectoryId === trajectory.trajectoryId && item.parentReason === "subagent",
          );
        if (!child) {
          findings.push({
            id: findingId("subagent_orphan", trajectory.trajectoryId, [step.stepId], action.actionId),
            detector: "subagent_orphan",
            severity: "high",
            sessionId: session.sessionId,
            trajectoryId: trajectory.trajectoryId,
            stepIds: [step.stepId],
            actionIds: [action.actionId],
            evidence: `Subagent spawn ${action.name} has no matching child trajectory`,
            clusterKey: action.actionId,
          });
        }
      }
    }
  }
  return findings;
}

function findChild(session: NormalizedSession, childId: string) {
  return session.trajectories.find(
    (trajectory) =>
      trajectory.trajectoryId === childId ||
      trajectory.trajectoryId.endsWith(`/subagent/${childId}`) ||
      trajectory.sourcePath.includes(childId),
  );
}

export const subagentOrphanDetector: Detector = {
  id: "subagent_orphan",
  detect: detectSubagentOrphan,
};
