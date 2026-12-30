import type { DetectorDocument, FailureFinding } from "./types.ts"

function normalizeCommand(command: string): string {
  return command.replace(/\s+/g, " ").trim()
}

export function detectShellRetryLoop(doc: DetectorDocument): FailureFinding[] {
  const findings: FailureFinding[] = []
  for (const trajectory of doc.trajectories) {
    const window: Array<{ command: string; step_id: number; action_id: string; failed: boolean }> = []
    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        if (action.canonical_type !== "shell_command" && !action.command) continue
        const command = normalizeCommand(action.command ?? "")
        if (!command) continue
        const failed = action.errored || (action.exit_code !== undefined && action.exit_code !== 0)
        window.push({ command, step_id: step.step_id, action_id: action.action_id, failed })
      }
    }

    const byCommand = new Map<string, typeof window>()
    for (const item of window) {
      const list = byCommand.get(item.command) ?? []
      list.push(item)
      byCommand.set(item.command, list)
    }

    for (const [command, items] of byCommand) {
      const failures = items.filter((item) => item.failed)
      if (items.length >= 3 && failures.length >= 2) {
        findings.push({
          detector: "shell_retry_loop",
          severity: failures.length >= 4 ? "high" : "medium",
          trajectory_id: trajectory.trajectory_id,
          ...(trajectory.session_id ? { session_id: trajectory.session_id } : {}),
          step_ids: [...new Set(items.map((item) => item.step_id))],
          action_ids: items.map((item) => item.action_id),
          evidence: `Shell command retried ${items.length} times (${failures.length} failures): ${command.slice(0, 180)}`,
          cluster_key: command.slice(0, 120),
        })
      }
    }
  }
  return findings
}
