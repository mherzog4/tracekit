import { findingId, isShellAction, normalizeCommand } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";

export function detectContextRotPostCompaction(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    const compactionIndexes = trajectory.steps
      .map((step, index) => (step.compaction ? index : -1))
      .filter((index) => index >= 0);
    for (const compactIndex of compactionIndexes) {
      const before = trajectory.steps.slice(0, compactIndex);
      const after = trajectory.steps.slice(compactIndex + 1);
      const failedBefore = new Set<string>();
      for (const step of before) {
        for (const action of step.actions) {
          if (isShellAction(action) && action.command && (action.errored || (action.exitCode ?? 0) !== 0)) {
            failedBefore.add(normalizeCommand(action.command));
          }
        }
      }
      const originalUser = before.find((step) => step.source === "user")?.text ?? "";
      for (const step of after) {
        if (step.source === "user" && originalUser && similar(step.text, originalUser)) {
          findings.push({
            id: findingId(
              "context_rot_post_compaction",
              trajectory.trajectoryId,
              [trajectory.steps[compactIndex]!.stepId, step.stepId],
              "restated-task",
            ),
            detector: "context_rot_post_compaction",
            severity: "high",
            sessionId: session.sessionId,
            trajectoryId: trajectory.trajectoryId,
            stepIds: [trajectory.steps[compactIndex]!.stepId, step.stepId],
            evidence: "User restated the original task after compaction",
            clusterKey: "restated-task",
          });
        }
        for (const action of step.actions) {
          if (!isShellAction(action) || !action.command) continue;
          const command = normalizeCommand(action.command);
          if (failedBefore.has(command) && (action.errored || (action.exitCode ?? 0) !== 0)) {
            findings.push({
              id: findingId(
                "context_rot_post_compaction",
                trajectory.trajectoryId,
                [trajectory.steps[compactIndex]!.stepId, step.stepId],
                command,
              ),
              detector: "context_rot_post_compaction",
              severity: "high",
              sessionId: session.sessionId,
              trajectoryId: trajectory.trajectoryId,
              stepIds: [trajectory.steps[compactIndex]!.stepId, step.stepId],
              actionIds: [action.actionId],
              evidence: `Failed pre-compaction command repeated after compaction: ${command}`,
              clusterKey: command,
            });
          }
        }
      }
    }
  }
  return findings;
}

function similar(a: string, b: string): boolean {
  const left = a.toLowerCase().replace(/\s+/g, " ").trim();
  const right = b.toLowerCase().replace(/\s+/g, " ").trim();
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

export const contextRotPostCompactionDetector: Detector = {
  id: "context_rot_post_compaction",
  detect: detectContextRotPostCompaction,
};
