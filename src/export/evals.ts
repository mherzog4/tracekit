import { contentText } from "../atif/document.ts"
import type { AtifDocument } from "../atif/types.ts"
import type { FailureFinding } from "../detectors/types.ts"

export interface EvalRow {
  id: string
  harness: string
  session_id?: string
  trajectory_id: string
  parent_trajectory_id?: string
  prompt: string
  messages: Array<{ role: string; content: string }>
  metrics?: Record<string, unknown>
  failures: FailureFinding[]
}

export function documentToEvalRows(doc: AtifDocument, findings: FailureFinding[]): EvalRow[] {
  return doc.trajectories.map((bundle) => {
    const messages = bundle.steps.map((record) => ({
      role: record.step.source === "agent" ? "assistant" : record.step.source,
      content: contentText(record.step.content),
    }))
    const prompt = messages.find((message) => message.role === "user")?.content ?? ""
    return {
      id: bundle.record.trajectory_id,
      harness: bundle.record.trajectory.agent.name,
      ...(bundle.record.session_id ? { session_id: bundle.record.session_id } : {}),
      trajectory_id: bundle.record.trajectory_id,
      ...(bundle.record.trajectory.parent_trajectory_id
        ? { parent_trajectory_id: bundle.record.trajectory.parent_trajectory_id }
        : {}),
      prompt,
      messages,
      ...(bundle.record.trajectory.final_metrics ? { metrics: bundle.record.trajectory.final_metrics as Record<string, unknown> } : {}),
      failures: findings.filter((finding) => finding.trajectory_id === bundle.record.trajectory_id),
    }
  })
}
