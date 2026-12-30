import type { DetectorDocument, FailureFinding } from "./types.ts"

const VERIFY = /\b(test|pytest|vitest|jest|lint|typecheck|tsc|cargo test|go test|npm test|bun test|make test)\b/i
const DONE = /\b(done|fixed|complete|completed|all tests pass|should work|ready to merge)\b/i

export function detectVerificationSkip(doc: DetectorDocument): FailureFinding[] {
  const findings: FailureFinding[] = []
  for (const trajectory of doc.trajectories) {
    let lastWriteStep: number | undefined
    let lastWriteActions: string[] = []
    let verifiedAfterWrite = false

    for (const step of trajectory.steps) {
      const writes = step.actions.filter(
        (action) => action.canonical_type === "file_write" || /^(edit|write|multiedit|apply_patch)$/i.test(action.name),
      )
      if (writes.length > 0) {
        lastWriteStep = step.step_id
        lastWriteActions = writes.map((action) => action.action_id)
        verifiedAfterWrite = false
      }
      const verified = step.actions.some(
        (action) =>
          (action.canonical_type === "shell_command" && VERIFY.test(action.command ?? "")) ||
          action.canonical_type === "file_read",
      )
      if (verified && lastWriteStep !== undefined) verifiedAfterWrite = true

      if (step.source === "agent" && DONE.test(step.text) && lastWriteStep !== undefined && !verifiedAfterWrite) {
        findings.push({
          detector: "verification_skip",
          severity: "high",
          trajectory_id: trajectory.trajectory_id,
          ...(trajectory.session_id ? { session_id: trajectory.session_id } : {}),
          step_ids: [lastWriteStep, step.step_id],
          action_ids: lastWriteActions,
          evidence: `Agent claimed completion at step ${step.step_id} after writes at step ${lastWriteStep} without a subsequent test, lint, or read verification`,
          cluster_key: `write@${lastWriteStep}`,
        })
        lastWriteStep = undefined
      }
    }
  }
  return findings
}
