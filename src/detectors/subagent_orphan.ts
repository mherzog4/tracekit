import type { DetectorDocument, FailureFinding } from "./types.ts"

const SUBAGENT_TOOLS = /^(task|agent|spawn_agent|invoke_subagent|delegate_to_agent)$/i

export function detectSubagentOrphan(doc: DetectorDocument): FailureFinding[] {
  const findings: FailureFinding[] = []
  const byParent = new Map<string, typeof doc.trajectories>()
  for (const trajectory of doc.trajectories) {
    if (!trajectory.parent_trajectory_id) continue
    if (trajectory.parent_reason && trajectory.parent_reason !== "subagent") continue
    const list = byParent.get(trajectory.parent_trajectory_id) ?? []
    list.push(trajectory)
    byParent.set(trajectory.parent_trajectory_id, list)
  }

  for (const trajectory of doc.trajectories) {
    const launches = trajectory.steps.flatMap((step) =>
      step.actions
        .filter((action) => action.canonical_type === "subagent" || SUBAGENT_TOOLS.test(action.name))
        .map((action) => ({ step, action })),
    )
    const children = byParent.get(trajectory.trajectory_id) ?? []
    if (launches.length > children.length) {
      const missing = launches.slice(children.length)
      findings.push({
        detector: "subagent_orphan",
        severity: "high",
        trajectory_id: trajectory.trajectory_id,
        ...(trajectory.session_id ? { session_id: trajectory.session_id } : {}),
        step_ids: missing.map((item) => item.step.step_id),
        action_ids: missing.map((item) => item.action.action_id),
        evidence: `${launches.length} subagent launch(es) but only ${children.length} child trajector${children.length === 1 ? "y" : "ies"} were ingested`,
        cluster_key: `missing-child:${trajectory.trajectory_id}`,
      })
    }

    for (const child of children) {
      const unfinished = !child.status || child.status === "running" || child.steps.length === 0
      const parentSawResult = trajectory.steps.some((step) =>
        step.actions.some(
          (action) =>
            (action.canonical_type === "subagent" || SUBAGENT_TOOLS.test(action.name)) &&
            action.output_text.length > 0 &&
            !action.errored,
        ),
      )
      if (unfinished || !parentSawResult) {
        findings.push({
          detector: "subagent_orphan",
          severity: unfinished ? "high" : "medium",
          trajectory_id: child.trajectory_id,
          ...(child.session_id ? { session_id: child.session_id } : {}),
          step_ids: child.steps.map((step) => step.step_id),
          action_ids: [],
          evidence: unfinished
            ? `Subagent trajectory ${child.trajectory_id} looks unfinished (status=${child.status ?? "unknown"}, steps=${child.steps.length})`
            : `Parent ${trajectory.trajectory_id} launched a subagent but never recorded a successful result`,
          cluster_key: `orphan:${child.trajectory_id}`,
        })
      }
    }
  }
  return findings
}
