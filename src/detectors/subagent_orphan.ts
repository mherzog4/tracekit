import { findingId } from "../model/helpers";
import type { Detector, Finding, NormalizedAction, NormalizedSession, NormalizedTrajectory } from "../model/types";
import { actionFailed, jaccard, normalizeClusterKey } from "./pure";

const SUBAGENT_TOOLS = new Set(["task", "agent", "spawn_agent", "subagent"]);
const ACKNOWLEDGE_FAILURE = /\b(?:fail(?:ed|ure)?|error|retry|unsuccessful|could not|couldn't|ignored)\b/i;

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

    const unusedChildren = session.trajectories.filter(
      (item) => item.parentTrajectoryId === trajectory.trajectoryId && item.parentReason === "subagent",
    );
    const claimed = new Set<string>();

    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        const isSpawn = action.canonicalType === "subagent" || SUBAGENT_TOOLS.has(action.name.toLowerCase());
        if (!isSpawn) continue;
        const child = resolveChild(session, action.childTrajectoryId, unusedChildren, claimed);
        if (!child) {
          const clusterKey = normalizeClusterKey(action.childTrajectoryId ?? action.actionId);
          findings.push({
            id: findingId("subagent_orphan", trajectory.trajectoryId, [step.stepId], clusterKey),
            detector: "subagent_orphan",
            severity: "high",
            sessionId: session.sessionId,
            trajectoryId: trajectory.trajectoryId,
            stepIds: [step.stepId],
            actionIds: [action.actionId],
            evidence: `Subagent spawn ${action.name} has no matching child trajectory`,
            clusterKey,
          });
          continue;
        }
        claimed.add(child.trajectoryId);
        if (childFailed(child) && parentIgnoredFailure(trajectory, step.stepId, child, action)) {
          findings.push({
            id: findingId("subagent_orphan", trajectory.trajectoryId, [step.stepId], "ignored-failed-child"),
            detector: "subagent_orphan",
            severity: "high",
            sessionId: session.sessionId,
            trajectoryId: trajectory.trajectoryId,
            stepIds: [step.stepId],
            actionIds: [action.actionId],
            evidence: `Parent ignored failed subagent ${child.trajectoryId}`,
            clusterKey: "ignored-failed-child",
            details: { childTrajectoryId: child.trajectoryId },
          });
        }
      }
    }
  }
  return findings;
}

function resolveChild(
  session: NormalizedSession,
  childId: string | undefined,
  unusedChildren: NormalizedTrajectory[],
  claimed: Set<string>,
): NormalizedTrajectory | undefined {
  if (childId) {
    return findChild(session, childId);
  }
  return unusedChildren.find((child) => !claimed.has(child.trajectoryId));
}

function findChild(session: NormalizedSession, childId: string): NormalizedTrajectory | undefined {
  return session.trajectories.find(
    (trajectory) =>
      trajectory.trajectoryId === childId ||
      trajectory.trajectoryId.endsWith(`/subagent/${childId}`) ||
      trajectory.sourcePath.includes(childId),
  );
}

function childFailed(child: NormalizedTrajectory): boolean {
  if (child.status && /fail|error|cancel/i.test(child.status)) return true;
  const last = child.steps[child.steps.length - 1];
  if (!last) return false;
  if (/error|fail/i.test(last.stopReason ?? "")) return true;
  const lastAction = last.actions[last.actions.length - 1];
  return Boolean(lastAction && actionFailed(lastAction));
}

function parentIgnoredFailure(
  parent: NormalizedTrajectory,
  spawnStepId: number,
  child: NormalizedTrajectory,
  spawn: NormalizedAction,
): boolean {
  const later = parent.steps.filter((step) => step.stepId > spawnStepId);
  if (later.length === 0) return false;
  const originalPrompt = spawnPrompt(spawn);
  const mentioned = later.some(
    (step) =>
      ACKNOWLEDGE_FAILURE.test(step.text) ||
      step.text.includes(child.trajectoryId) ||
      step.actions.some((action) => isRelatedRetry(action, originalPrompt, child)),
  );
  return !mentioned;
}

function spawnPrompt(action: NormalizedAction): string {
  for (const key of ["prompt", "description", "task", "instruction"]) {
    const value = action.arguments[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

function isRelatedRetry(action: NormalizedAction, originalPrompt: string, child: NormalizedTrajectory): boolean {
  const isSpawn = action.canonicalType === "subagent" || SUBAGENT_TOOLS.has(action.name.toLowerCase());
  if (!isSpawn) return false;
  if (action.childTrajectoryId && action.childTrajectoryId === child.trajectoryId) return true;
  const nextPrompt = spawnPrompt(action);
  if (!originalPrompt || !nextPrompt) return false;
  return jaccard(originalPrompt, nextPrompt) >= 0.4;
}

export const subagentOrphanDetector: Detector = {
  id: "subagent_orphan",
  detect: detectSubagentOrphan,
};
