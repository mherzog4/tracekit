import { findingId } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";
import {
  actionFailed,
  commandOf,
  commandsSimilar,
  isEditAction,
  isShellAction,
  normalizeClusterKey,
  normalizeCommand,
  SHELL_RETRY_MIN_REPEATS,
} from "./pure";

interface RetryRun {
  representative: string;
  commands: string[];
  stepIds: number[];
  actionIds: string[];
}

export function detectShellRetryLoop(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    let run: RetryRun | undefined;
    const flush = () => {
      if (!run || run.stepIds.length < SHELL_RETRY_MIN_REPEATS) {
        run = undefined;
        return;
      }
      const clusterKey = normalizeClusterKey(run.representative);
      findings.push({
        id: findingId("shell_retry_loop", trajectory.trajectoryId, run.stepIds, clusterKey),
        detector: "shell_retry_loop",
        severity: run.stepIds.length >= 5 ? "high" : "medium",
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepIds: [...run.stepIds],
        actionIds: [...run.actionIds],
        evidence: `Failed shell command repeated ${run.stepIds.length} times without an intervening write: ${run.representative}`,
        clusterKey,
        details: {
          repeats: run.stepIds.length,
          representative: run.representative,
          commands: run.commands,
        },
      });
      run = undefined;
    };

    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        if (isEditAction(action)) {
          if (!actionFailed(action)) flush();
          continue;
        }
        if (!isShellAction(action)) continue;
        const command = commandOf(action);
        if (!command) continue;
        if (!actionFailed(action)) {
          flush();
          continue;
        }
        const normalized = normalizeCommand(command);
        if (run && commandsSimilar(run.representative, normalized)) {
          run.commands.push(normalized);
          run.stepIds.push(step.stepId);
          run.actionIds.push(action.actionId);
        } else {
          flush();
          run = {
            representative: normalized,
            commands: [normalized],
            stepIds: [step.stepId],
            actionIds: [action.actionId],
          };
        }
      }
    }
    flush();
  }
  return findings;
}

export const shellRetryLoopDetector: Detector = {
  id: "shell_retry_loop",
  detect: detectShellRetryLoop,
};
