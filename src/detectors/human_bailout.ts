import type { DetectorDocument, FailureFinding } from "./types.ts"

const BAILOUT = [
  /\b(stop|cancel|abort|never ?mind|forget it|i('ll| will) do it myself)\b/i,
  /\binterrupted\b/i,
  /\bpermission denied by user\b/i,
  /\buser (rejected|denied|cancelled|canceled)\b/i,
]

export function detectHumanBailout(doc: DetectorDocument): FailureFinding[] {
  const findings: FailureFinding[] = []
  for (const trajectory of doc.trajectories) {
    if (trajectory.status === "cancelled") {
      findings.push({
        detector: "human_bailout",
        severity: "medium",
        trajectory_id: trajectory.trajectory_id,
        ...(trajectory.session_id ? { session_id: trajectory.session_id } : {}),
        step_ids: trajectory.steps.slice(-1).map((step) => step.step_id),
        action_ids: [],
        evidence: `Trajectory status is cancelled`,
        cluster_key: "status:cancelled",
      })
    }

    for (const step of trajectory.steps) {
      if (step.stop_reason === "cancelled") {
        findings.push({
          detector: "human_bailout",
          severity: "medium",
          trajectory_id: trajectory.trajectory_id,
          ...(trajectory.session_id ? { session_id: trajectory.session_id } : {}),
          step_ids: [step.step_id],
          action_ids: step.actions.map((action) => action.action_id),
          evidence: `Step ${step.step_id} stop_reason=cancelled`,
          cluster_key: "stop:cancelled",
        })
      }
      if (step.source === "user" && BAILOUT.some((pattern) => pattern.test(step.text))) {
        findings.push({
          detector: "human_bailout",
          severity: "high",
          trajectory_id: trajectory.trajectory_id,
          ...(trajectory.session_id ? { session_id: trajectory.session_id } : {}),
          step_ids: [step.step_id],
          action_ids: [],
          evidence: `User bailout language: ${step.text.slice(0, 180)}`,
          cluster_key: "user-bailout",
        })
      }
      for (const action of step.actions) {
        if (/interrupted|rejected|denied by user|user cancelled/i.test(action.output_text) || action.errored && /approval/i.test(action.output_text)) {
          findings.push({
            detector: "human_bailout",
            severity: "medium",
            trajectory_id: trajectory.trajectory_id,
            ...(trajectory.session_id ? { session_id: trajectory.session_id } : {}),
            step_ids: [step.step_id],
            action_ids: [action.action_id],
            evidence: `Action ${action.name} ended with human interrupt/denial: ${action.output_text.slice(0, 160)}`,
            cluster_key: `action:${action.name}`,
          })
        }
      }
    }
  }
  return findings
}
