import type { DetectorDocument, FailureFinding } from "./types.ts"

const HALLUCINATION = [
  /no such file or directory/i,
  /file does not exist/i,
  /cannot find (the )?(file|path|module)/i,
  /enoent/i,
  /command not found/i,
  /not recognized as an internal or external command/i,
  /unknown tool/i,
  /tool .* not found/i,
  /is not a valid tool/i,
  /no such command/i,
]

export function detectHallucinatedPathOrTool(doc: DetectorDocument): FailureFinding[] {
  const findings: FailureFinding[] = []
  for (const trajectory of doc.trajectories) {
    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        const haystack = `${action.output_text}\n${action.name}`
        const matched = HALLUCINATION.find((pattern) => pattern.test(haystack))
        if (!matched && !(action.errored && /not found|enoent|unknown/i.test(action.output_text))) continue
        const target = action.path ?? action.command ?? action.name
        findings.push({
          detector: "hallucinated_path_or_tool",
          severity: "medium",
          trajectory_id: trajectory.trajectory_id,
          ...(trajectory.session_id ? { session_id: trajectory.session_id } : {}),
          step_ids: [step.step_id],
          action_ids: [action.action_id],
          evidence: `Action ${action.name} referenced a missing path or tool (${target}): ${action.output_text.slice(0, 180)}`,
          cluster_key: `${action.name}:${target}`.slice(0, 120),
        })
      }
    }
  }
  return findings
}
