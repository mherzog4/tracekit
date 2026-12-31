import { findingId } from "../model/helpers";
import type { Detector, Finding, NormalizedSession, NormalizedStep } from "../model/types";
import {
  actionFailed,
  actionSucceeded,
  commandOf,
  commandsSimilar,
  CONTEXT_ROT_RESTATE_JACCARD,
  CONTEXT_ROT_STEP_WINDOW,
  CONTEXT_ROT_SUCCESS_DROP,
  isReadAction,
  isShellAction,
  jaccard,
  normalizeClusterKey,
  normalizeCommand,
  pathOf,
} from "./pure";

export function detectContextRotPostCompaction(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    const compactionIndexes = trajectory.steps
      .map((step, index) => (step.compaction ? index : -1))
      .filter((index) => index >= 0);
    for (const compactIndex of compactionIndexes) {
      const compactStep = trajectory.steps[compactIndex]!;
      const before = trajectory.steps.slice(0, compactIndex);
      const after = trajectory.steps.slice(compactIndex + 1, compactIndex + 1 + CONTEXT_ROT_STEP_WINDOW);
      if (after.length === 0) continue;

      const failedBefore = collectFailedCommands(before);
      const readsBefore = collectReadPaths(before);
      const originalUser = before.find((step) => step.source === "user")?.text ?? "";
      const beforeRate = toolSuccessRate(before);
      const afterRate = toolSuccessRate(after);

      const restated = after.find(
        (step) => step.source === "user" && originalUser && isRestatement(step.text, originalUser),
      );
      if (restated) {
        findings.push({
          id: findingId(
            "context_rot_post_compaction",
            trajectory.trajectoryId,
            [compactStep.stepId, restated.stepId],
            "restated-task",
          ),
          detector: "context_rot_post_compaction",
          severity: "high",
          sessionId: session.sessionId,
          trajectoryId: trajectory.trajectoryId,
          stepIds: [compactStep.stepId, restated.stepId],
          evidence: "User restated the original task after compaction",
          clusterKey: "restated-task",
          details: { window: CONTEXT_ROT_STEP_WINDOW, jaccard: jaccard(restated.text, originalUser) },
        });
      }

      for (const step of after) {
        for (const action of step.actions) {
          if (isShellAction(action) && commandOf(action) && actionFailed(action)) {
            const command = normalizeCommand(commandOf(action)!);
            const repeated = [...failedBefore].find((prior) => commandsSimilar(prior, command));
            if (repeated) {
              const clusterKey = normalizeClusterKey(command);
              findings.push({
                id: findingId(
                  "context_rot_post_compaction",
                  trajectory.trajectoryId,
                  [compactStep.stepId, step.stepId],
                  clusterKey,
                ),
                detector: "context_rot_post_compaction",
                severity: "high",
                sessionId: session.sessionId,
                trajectoryId: trajectory.trajectoryId,
                stepIds: [compactStep.stepId, step.stepId],
                actionIds: [action.actionId],
                evidence: `Failed pre-compaction command repeated after compaction: ${command}`,
                clusterKey,
              });
            }
          }
        }
      }

      const repeatedReads = repeatedReadPaths(after, readsBefore);
      if (repeatedReads.length > 0) {
        const clusterKey = normalizeClusterKey(repeatedReads[0]!);
        findings.push({
          id: findingId(
            "context_rot_post_compaction",
            trajectory.trajectoryId,
            [compactStep.stepId, ...after.map((step) => step.stepId)],
            `reread:${clusterKey}`,
          ),
          detector: "context_rot_post_compaction",
          severity: "medium",
          sessionId: session.sessionId,
          trajectoryId: trajectory.trajectoryId,
          stepIds: [compactStep.stepId, ...after.map((step) => step.stepId)],
          evidence: `Repeated file reads after compaction: ${repeatedReads.slice(0, 3).join(", ")}`,
          clusterKey: `reread:${clusterKey}`,
          details: { paths: repeatedReads, window: CONTEXT_ROT_STEP_WINDOW },
        });
      }

      if (
        beforeRate !== undefined &&
        afterRate !== undefined &&
        countTools(after) >= 3 &&
        beforeRate - afterRate >= CONTEXT_ROT_SUCCESS_DROP
      ) {
        findings.push({
          id: findingId(
            "context_rot_post_compaction",
            trajectory.trajectoryId,
            [compactStep.stepId],
            "success-rate-drop",
          ),
          detector: "context_rot_post_compaction",
          severity: "high",
          sessionId: session.sessionId,
          trajectoryId: trajectory.trajectoryId,
          stepIds: [compactStep.stepId, ...after.map((step) => step.stepId)],
          evidence: `Tool success rate dropped from ${pct(beforeRate)} to ${pct(afterRate)} after compaction`,
          clusterKey: "success-rate-drop",
          details: { beforeRate, afterRate, window: CONTEXT_ROT_STEP_WINDOW },
        });
      }
    }
  }
  return findings;
}

function isRestatement(candidate: string, original: string): boolean {
  const left = candidate.trim();
  const right = original.trim();
  if (!left || !right) return false;
  const lengthRatio = Math.min(left.length, right.length) / Math.max(left.length, right.length);
  if (lengthRatio < 0.5) return false;
  return jaccard(left, right) >= CONTEXT_ROT_RESTATE_JACCARD;
}

function collectFailedCommands(steps: NormalizedStep[]): Set<string> {
  const failed = new Set<string>();
  for (const step of steps) {
    for (const action of step.actions) {
      const command = commandOf(action);
      if (isShellAction(action) && command && actionFailed(action)) {
        failed.add(normalizeCommand(command));
      }
    }
  }
  return failed;
}

function collectReadPaths(steps: NormalizedStep[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const step of steps) {
    for (const action of step.actions) {
      if (!isReadAction(action) || !actionSucceeded(action)) continue;
      const path = pathOf(action);
      if (!path) continue;
      counts.set(path, (counts.get(path) ?? 0) + 1);
    }
  }
  return counts;
}

function repeatedReadPaths(after: NormalizedStep[], readsBefore: Map<string, number>): string[] {
  const afterCounts = collectReadPaths(after);
  const repeated: string[] = [];
  for (const [path, count] of afterCounts) {
    if (count >= 2 || (readsBefore.get(path) ?? 0) >= 1) repeated.push(path);
  }
  return repeated;
}

function toolSuccessRate(steps: NormalizedStep[]): number | undefined {
  let total = 0;
  let ok = 0;
  for (const step of steps) {
    for (const action of step.actions) {
      total += 1;
      if (actionSucceeded(action)) ok += 1;
    }
  }
  if (total === 0) return undefined;
  return ok / total;
}

function countTools(steps: NormalizedStep[]): number {
  return steps.reduce((sum, step) => sum + step.actions.length, 0);
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export const contextRotPostCompactionDetector: Detector = {
  id: "context_rot_post_compaction",
  detect: detectContextRotPostCompaction,
};
