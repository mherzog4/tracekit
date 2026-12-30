import { findingId, isShellAction, normalizeCommand } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";

export function detectShellRetryLoop(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    const runs: Array<{ command: string; stepIds: number[]; actionIds: string[]; errors: number }> = [];
    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        if (!isShellAction(action) || !action.command) continue;
        const command = normalizeCommand(action.command);
        const last = runs[runs.length - 1];
        if (last && last.command === command) {
          last.stepIds.push(step.stepId);
          last.actionIds.push(action.actionId);
          if (action.errored || (action.exitCode !== undefined && action.exitCode !== 0)) {
            last.errors += 1;
          }
        } else {
          runs.push({
            command,
            stepIds: [step.stepId],
            actionIds: [action.actionId],
            errors: action.errored || (action.exitCode !== undefined && action.exitCode !== 0) ? 1 : 0,
          });
        }
      }
    }
    for (const run of runs) {
      if (run.stepIds.length < 3) continue;
      findings.push({
        id: findingId("shell_retry_loop", trajectory.trajectoryId, run.stepIds, run.command),
        detector: "shell_retry_loop",
        severity: run.errors >= 2 ? "high" : "medium",
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepIds: run.stepIds,
        actionIds: run.actionIds,
        evidence: `Shell command repeated ${run.stepIds.length} times: ${run.command}`,
        clusterKey: run.command,
        details: { repeats: run.stepIds.length, errors: run.errors },
      });
    }
  }
  return findings;
}

export const shellRetryLoopDetector: Detector = {
  id: "shell_retry_loop",
  detect: detectShellRetryLoop,
};
