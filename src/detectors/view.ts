import { contentText, outputText } from "../atif/document.ts"
import type { AtifDocument } from "../atif/types.ts"
import { TRACEKIT_SOURCE_NAMESPACE } from "../atif/types.ts"
import type { DetectorAction, DetectorDocument, DetectorStep, DetectorTrajectory } from "./types.ts"

function actionPath(args: Record<string, unknown> | undefined, canonicalPath?: string): string | undefined {
  if (canonicalPath) return canonicalPath
  if (!args) return undefined
  for (const key of ["path", "file_path", "file", "target"]) {
    if (typeof args[key] === "string") return args[key] as string
  }
  return undefined
}

export function documentToDetectorView(doc: AtifDocument): DetectorDocument {
  const trajectories: DetectorTrajectory[] = doc.trajectories.map((bundle) => {
    const source = bundle.record.trajectory.extensions?.[TRACEKIT_SOURCE_NAMESPACE]
    const harness = source && typeof source.harness === "string" ? source.harness : bundle.record.trajectory.agent.name
    const steps: DetectorStep[] = bundle.steps.map((record) => {
      const step = record.step
      const actions: DetectorAction[] = (step.actions ?? []).map((action) => ({
        action_id: action.action_id,
        name: action.name,
        ...(action.arguments ? { arguments: action.arguments } : {}),
        output_text: outputText(action),
        errored: Boolean(action.errored || action.error),
        ...(action.canonical?.type ? { canonical_type: action.canonical.type } : {}),
        ...(action.canonical?.shell_command?.command
          ? { command: action.canonical.shell_command.command }
          : typeof action.arguments?.command === "string"
            ? { command: action.arguments.command }
            : typeof action.arguments?.cmd === "string"
              ? { command: action.arguments.cmd }
              : {}),
        ...(actionPath(action.arguments, action.canonical?.file_write?.path ?? action.canonical?.file_read?.path)
          ? { path: actionPath(action.arguments, action.canonical?.file_write?.path ?? action.canonical?.file_read?.path) }
          : {}),
        ...(action.canonical?.shell_command?.exit_code !== undefined
          ? { exit_code: action.canonical.shell_command.exit_code }
          : {}),
      }))
      return {
        step_id: step.step_id,
        source: step.source,
        text: contentText(step.content),
        ...(step.stop_reason ? { stop_reason: step.stop_reason } : {}),
        compaction: Boolean(step.compaction),
        ...(step.compaction?.summary ? { compaction_summary: step.compaction.summary } : {}),
        ...(step.metrics?.input_tokens !== undefined ? { input_tokens: step.metrics.input_tokens } : {}),
        ...(step.metrics?.output_tokens !== undefined ? { output_tokens: step.metrics.output_tokens } : {}),
        ...(step.metrics?.cost_usd !== undefined ? { cost_usd: step.metrics.cost_usd } : {}),
        actions,
      }
    })
    return {
      trajectory_id: bundle.record.trajectory_id,
      ...(bundle.record.session_id ? { session_id: bundle.record.session_id } : {}),
      ...(bundle.record.trajectory.parent_trajectory_id
        ? { parent_trajectory_id: bundle.record.trajectory.parent_trajectory_id }
        : {}),
      ...(bundle.record.trajectory.parent_reason ? { parent_reason: bundle.record.trajectory.parent_reason } : {}),
      ...(bundle.record.trajectory.status ? { status: bundle.record.trajectory.status } : {}),
      harness,
      steps,
    }
  })
  return { trajectories }
}
