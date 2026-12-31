import { runDetectors } from "../detectors/index";
import type { Finding, NormalizedSession } from "../model/types";

export function sessionsToEvalJsonl(
  sessions: NormalizedSession[],
  findingsFor: (session: NormalizedSession) => Finding[] = runDetectors,
): string {
  const rows = sessions.map((session) => {
    const root = session.trajectories.find((trajectory) => !trajectory.parentTrajectoryId) ?? session.trajectories[0];
    const prompt = root?.steps.find((step) => step.source === "user")?.text ?? "";
    const findings = findingsFor(session);
    return {
      id: session.sessionId,
      session_id: session.sessionId,
      harness: session.harness,
      cwd: session.cwd,
      prompt,
      trajectory_count: session.trajectories.length,
      step_count: session.trajectories.reduce((sum, trajectory) => sum + trajectory.steps.length, 0),
      failures: findings.map((finding) => ({
        detector: finding.detector,
        severity: finding.severity,
        trajectory_id: finding.trajectoryId,
        step_ids: finding.stepIds,
        evidence: finding.evidence,
      })),
      messages: (root?.steps ?? []).map((step) => ({
        step_id: step.stepId,
        role: step.source,
        text: step.text,
        actions: step.actions.map((action) => ({
          name: action.name,
          arguments: action.arguments,
          errored: action.errored,
        })),
        metrics: step.metrics,
      })),
    };
  });
  return rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
}
