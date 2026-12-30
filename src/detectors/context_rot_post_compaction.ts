import type { DetectorDocument, FailureFinding } from "./types.ts"

const ROT_HINTS = [
  /already (did|ran|checked|fixed)/i,
  /as i (said|mentioned) (before|earlier)/i,
  /let me start over/i,
  /i('ll| will) re-?(read|check|run)/i,
]

export function detectContextRotPostCompaction(doc: DetectorDocument): FailureFinding[] {
  const findings: FailureFinding[] = []
  for (const trajectory of doc.trajectories) {
    const compactionIndexes = trajectory.steps
      .map((step, index) => (step.compaction ? index : -1))
      .filter((index) => index >= 0)
    for (const index of compactionIndexes) {
      const after = trajectory.steps.slice(index + 1)
      if (after.length === 0) continue
      const repeatedReads = new Map<string, number>()
      const failed = after.flatMap((step) => step.actions.filter((action) => action.errored))
      for (const step of after) {
        for (const action of step.actions) {
          if (action.canonical_type === "file_read" && action.path) {
            repeatedReads.set(action.path, (repeatedReads.get(action.path) ?? 0) + 1)
          }
        }
      }
      const reread = [...repeatedReads.entries()].filter(([, count]) => count >= 2)
      const hint = after.some((step) => ROT_HINTS.some((pattern) => pattern.test(step.text)))
      const tokenSpike = after.some((step, i) => {
        if (i === 0) return false
        const prev = after[i - 1]?.input_tokens
        return prev !== undefined && step.input_tokens !== undefined && step.input_tokens > prev * 1.4 && step.input_tokens > 8000
      })
      if (reread.length > 0 || hint || (failed.length >= 2 && after.length >= 3) || tokenSpike) {
        const compaction = trajectory.steps[index]
        findings.push({
          detector: "context_rot_post_compaction",
          severity: failed.length >= 3 || reread.length >= 2 ? "high" : "medium",
          trajectory_id: trajectory.trajectory_id,
          ...(trajectory.session_id ? { session_id: trajectory.session_id } : {}),
          step_ids: [compaction?.step_id ?? index + 1, ...after.map((step) => step.step_id)],
          action_ids: after.flatMap((step) => step.actions.map((action) => action.action_id)),
          evidence: [
            `Post-compaction steps=${after.length}`,
            reread.length ? `re-read ${reread.map(([path]) => path).join(", ")}` : "",
            failed.length ? `${failed.length} errored actions` : "",
            hint ? "agent language indicates lost context" : "",
            tokenSpike ? "input tokens climbed after compaction" : "",
          ]
            .filter(Boolean)
            .join("; "),
          cluster_key: `compaction@${compaction?.step_id ?? index + 1}`,
        })
      }
    }
  }
  return findings
}
