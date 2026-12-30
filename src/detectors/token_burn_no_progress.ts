import type { DetectorDocument, FailureFinding } from "./types.ts"

export function detectTokenBurnNoProgress(doc: DetectorDocument): FailureFinding[] {
  const findings: FailureFinding[] = []
  for (const trajectory of doc.trajectories) {
    let streak: typeof trajectory.steps = []
    let burned = 0

    const flush = () => {
      if (streak.length >= 4 && burned >= 12000) {
        findings.push({
          detector: "token_burn_no_progress",
          severity: burned >= 40000 ? "high" : "medium",
          trajectory_id: trajectory.trajectory_id,
          ...(trajectory.session_id ? { session_id: trajectory.session_id } : {}),
          step_ids: streak.map((step) => step.step_id),
          action_ids: streak.flatMap((step) => step.actions.map((action) => action.action_id)),
          evidence: `${streak.length} agent steps consumed ~${burned} tokens without a successful write, passing test, or new unique productive action`,
          cluster_key: `burn:${streak[0]?.step_id ?? 0}-${streak[streak.length - 1]?.step_id ?? 0}`,
        })
      }
      streak = []
      burned = 0
    }

    for (const step of trajectory.steps) {
      if (step.source !== "agent") {
        flush()
        continue
      }
      const productive = step.actions.some(
        (action) =>
          !action.errored &&
          (action.canonical_type === "file_write" ||
            (action.canonical_type === "shell_command" && /\b(test|pytest|vitest|jest)\b/i.test(action.command ?? "") && (action.exit_code ?? 0) === 0)),
      )
      const tokens = (step.input_tokens ?? 0) + (step.output_tokens ?? 0)
      if (!productive && tokens > 0) {
        streak.push(step)
        burned += tokens
      } else {
        flush()
      }
    }
    flush()
  }
  return findings
}
