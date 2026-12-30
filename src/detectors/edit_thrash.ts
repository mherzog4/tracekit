import type { DetectorDocument, FailureFinding } from "./types.ts"

export function detectEditThrash(doc: DetectorDocument): FailureFinding[] {
  const findings: FailureFinding[] = []
  for (const trajectory of doc.trajectories) {
    const byPath = new Map<string, Array<{ step_id: number; action_id: string }>>()
    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        const isWrite =
          action.canonical_type === "file_write" ||
          /^(edit|write|multiedit|apply_patch|patch)$/i.test(action.name)
        if (!isWrite || !action.path) continue
        const list = byPath.get(action.path) ?? []
        list.push({ step_id: step.step_id, action_id: action.action_id })
        byPath.set(action.path, list)
      }
    }
    for (const [path, edits] of byPath) {
      if (edits.length >= 4) {
        findings.push({
          detector: "edit_thrash",
          severity: edits.length >= 7 ? "high" : "medium",
          trajectory_id: trajectory.trajectory_id,
          ...(trajectory.session_id ? { session_id: trajectory.session_id } : {}),
          step_ids: [...new Set(edits.map((edit) => edit.step_id))],
          action_ids: edits.map((edit) => edit.action_id),
          evidence: `File ${path} was written/edited ${edits.length} times`,
          cluster_key: path,
        })
      }
    }
  }
  return findings
}
