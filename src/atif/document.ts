import type {
  Action,
  AtifDocument,
  ContentPart,
  ExtensionRecord,
  FinalMetrics,
  SessionRecord,
  Step,
  StepMetrics,
  StepRecord,
  Trajectory,
  TrajectoryBundle,
  TrajectoryRecord,
} from "./types.ts"
import { TRACEKIT_SOURCE_NAMESPACE } from "./types.ts"

export function contentText(parts: ContentPart[] | undefined): string {
  if (!parts) return ""
  return parts
    .map((part) => {
      if (part.text) return part.text
      if (part.reasoning?.text) return part.reasoning.text
      return ""
    })
    .filter(Boolean)
    .join("\n")
}

export function outputText(action: Action): string {
  return contentText(action.output)
}

export function textPart(text: string): ContentPart {
  return { type: "text", text }
}

export function reasoningPart(text: string, extras?: { summarized?: boolean; signature?: string }): ContentPart {
  return {
    type: "reasoning",
    reasoning: {
      text,
      ...(extras?.summarized ? { summarized: true } : {}),
      ...(extras?.signature ? { signature: extras.signature } : {}),
    },
  }
}

export function actionPart(action_id: string): ContentPart {
  return { type: "action", action_id }
}

export function nowTimestamp(date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z")
}

export function durationMs(start?: string, end?: string): number | undefined {
  if (!start || !end) return undefined
  const a = Date.parse(start)
  const b = Date.parse(end)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return undefined
  return Math.max(0, b - a)
}

function addMetric(total: number | undefined, value: number | undefined): number | undefined {
  if (value === undefined) return total
  return (total ?? 0) + value
}

export function rollupMetrics(steps: Step[]): FinalMetrics {
  const metrics: FinalMetrics = { total_steps: steps.length }
  let llmCalls = 0
  let costComplete = true
  let sawCost = false
  let costSource: string | undefined
  let costSourceAgrees = true

  for (const step of steps) {
    const m = step.metrics
    if (m) {
      metrics.total_input_tokens = addMetric(metrics.total_input_tokens, m.input_tokens)
      metrics.total_output_tokens = addMetric(metrics.total_output_tokens, m.output_tokens)
      metrics.total_cache_read_tokens = addMetric(metrics.total_cache_read_tokens, m.cache_read_tokens)
      metrics.total_cache_write_tokens = addMetric(metrics.total_cache_write_tokens, m.cache_write_tokens)
      metrics.total_reasoning_tokens = addMetric(metrics.total_reasoning_tokens, m.reasoning_tokens)
      if (m.cost_usd !== undefined) {
        metrics.total_cost_usd = addMetric(metrics.total_cost_usd, m.cost_usd)
        sawCost = true
        if (m.cost_source) {
          if (costSource && costSource !== m.cost_source) costSourceAgrees = false
          costSource = m.cost_source
        }
      } else if (step.source === "agent") {
        costComplete = false
      }
    } else if (step.source === "agent") {
      costComplete = false
    }

    const isLlm =
      Boolean(step.metrics) ||
      (step.source === "agent" &&
        ((step.content ?? []).some((part) => part.type !== "action") || Boolean(step.stop_reason)))
    if (isLlm) llmCalls += 1

    for (const action of step.actions ?? []) {
      if (action.metrics) {
        llmCalls += 1
        metrics.total_input_tokens = addMetric(metrics.total_input_tokens, action.metrics.input_tokens)
        metrics.total_output_tokens = addMetric(metrics.total_output_tokens, action.metrics.output_tokens)
        if (action.metrics.cost_usd !== undefined) {
          metrics.total_cost_usd = addMetric(metrics.total_cost_usd, action.metrics.cost_usd)
          sawCost = true
        } else {
          costComplete = false
        }
      }
    }
  }

  metrics.total_llm_calls = llmCalls
  if (!costComplete || !sawCost) {
    delete metrics.total_cost_usd
  } else if (costSource && costSourceAgrees) {
    metrics.cost_source = costSource
  }
  return metrics
}

export function deriveStatus(steps: Step[], explicit?: string): string {
  if (explicit) return explicit
  const last = steps[steps.length - 1]
  if (!last) return "running"
  switch (last.stop_reason) {
    case "completed":
      return "completed"
    case "cancelled":
      return "cancelled"
    case "context_limit":
      return "context_limit"
    case "max_tokens":
    case "errored":
    case "timed_out":
    case "refused":
      return "failed"
    default:
      return last.source === "agent" ? "running" : "running"
  }
}

export function finalizeTrajectory(
  trajectory_id: string,
  trajectory: Trajectory,
  steps: Step[],
  session_id?: string,
): TrajectoryBundle {
  const numbered = steps.map((step, index) => ({ ...step, step_id: index + 1 }))
  const start = numbered.find((step) => step.start_time)?.start_time ?? trajectory.start_time
  const end =
    [...numbered].reverse().find((step) => step.end_time)?.end_time ??
    [...numbered].reverse().find((step) => step.start_time)?.start_time ??
    trajectory.end_time
  const final_metrics = rollupMetrics(numbered)
  const duration = durationMs(start, end)
  if (duration !== undefined) final_metrics.total_duration_ms = duration

  const record: TrajectoryRecord = {
    type: "trajectory",
    ...(session_id ? { session_id } : {}),
    trajectory_id,
    trajectory: {
      ...trajectory,
      ...(start ? { start_time: start } : {}),
      ...(end ? { end_time: end } : {}),
      step_count: numbered.length,
      ...(numbered.length > 0 ? { first_step_id: 1 } : {}),
      status: deriveStatus(numbered, trajectory.status),
      final_metrics,
      ancestor_trajectory_ids: trajectory.ancestor_trajectory_ids ?? [],
      trajectory_depth: trajectory.trajectory_depth ?? 0,
    },
  }

  return {
    record,
    steps: numbered.map((step) => ({
      type: "step" as const,
      ...(session_id ? { session_id } : {}),
      trajectory_id,
      step,
    })),
  }
}

export function attachLineage(bundles: TrajectoryBundle[]): TrajectoryBundle[] {
  const byId = new Map(bundles.map((bundle) => [bundle.record.trajectory_id, bundle]))
  const children = new Map<string, string[]>()

  for (const bundle of bundles) {
    const parent = bundle.record.trajectory.parent_trajectory_id
    if (!parent) continue
    const list = children.get(parent) ?? []
    list.push(bundle.record.trajectory_id)
    children.set(parent, list)
  }

  return bundles.map((bundle) => {
    const parent = bundle.record.trajectory.parent_trajectory_id
    const ancestors: string[] = []
    let cursor = parent
    const seen = new Set<string>()
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor)
      ancestors.unshift(cursor)
      cursor = byId.get(cursor)?.record.trajectory.parent_trajectory_id
    }
    return {
      ...bundle,
      record: {
        ...bundle.record,
        trajectory: {
          ...bundle.record.trajectory,
          ancestor_trajectory_ids: ancestors,
          child_trajectory_ids: children.get(bundle.record.trajectory_id) ?? [],
          trajectory_depth: ancestors.length,
        },
      },
    }
  })
}

export function documentFromBundles(
  bundles: TrajectoryBundle[],
  extras?: {
    sessions?: SessionRecord[]
    extensions?: ExtensionRecord[]
    create_time?: string
  },
): AtifDocument {
  const trajectories = attachLineage(bundles)
  return {
    meta: {
      schema_version: "ATIF-v2.0",
      document_type: "trajectories",
      create_time: extras?.create_time ?? nowTimestamp(),
      manifest: {
        trajectories: trajectories.map((bundle) => ({
          type: "trajectory",
          ...(bundle.record.session_id ? { session_id: bundle.record.session_id } : {}),
          trajectory_id: bundle.record.trajectory_id,
          trajectory: {
            agent: {
              name: bundle.record.trajectory.agent.name,
              ...(bundle.record.trajectory.agent.model
                ? { model: { name: bundle.record.trajectory.agent.model.name } }
                : {}),
            },
            ...(bundle.record.trajectory.status ? { status: bundle.record.trajectory.status } : {}),
            ...(bundle.record.trajectory.step_count !== undefined
              ? { step_count: bundle.record.trajectory.step_count }
              : {}),
            ...(bundle.record.trajectory.parent_trajectory_id
              ? { parent_trajectory_id: bundle.record.trajectory.parent_trajectory_id }
              : {}),
            ...(bundle.record.trajectory.parent_reason
              ? { parent_reason: bundle.record.trajectory.parent_reason }
              : {}),
          },
        })),
      },
    },
    sessions: extras?.sessions ?? [],
    trajectories,
    extensions: extras?.extensions ?? [],
  }
}

export function mergeDocuments(docs: AtifDocument[]): AtifDocument {
  if (docs.length === 0) {
    return {
      meta: { schema_version: "ATIF-v2.0", document_type: "trajectories", create_time: nowTimestamp() },
      sessions: [],
      trajectories: [],
      extensions: [],
    }
  }
  if (docs.length === 1) return docs[0] as AtifDocument

  const sessions: AtifDocument["sessions"] = []
  const trajectories: AtifDocument["trajectories"] = []
  const extensions: AtifDocument["extensions"] = []
  const seenSessions = new Set<string>()
  const seenTrajectories = new Set<string>()

  for (const [index, doc] of docs.entries()) {
    const sessionRemap = new Map<string, string>()
    for (const session of doc.sessions) {
      let session_id = session.session_id
      if (seenSessions.has(session_id)) session_id = `${session_id}#${index + 1}`
      sessionRemap.set(session.session_id, session_id)
      seenSessions.add(session_id)
      sessions.push({ ...session, session_id })
    }
    const trajectoryRemap = new Map<string, string>()
    for (const bundle of doc.trajectories) {
      let trajectory_id = bundle.record.trajectory_id
      if (seenTrajectories.has(trajectory_id)) trajectory_id = `${trajectory_id}#${index + 1}`
      trajectoryRemap.set(bundle.record.trajectory_id, trajectory_id)
      seenTrajectories.add(trajectory_id)
    }
    for (const bundle of doc.trajectories) {
      const trajectory_id = trajectoryRemap.get(bundle.record.trajectory_id) ?? bundle.record.trajectory_id
      const session_id = bundle.record.session_id
        ? (sessionRemap.get(bundle.record.session_id) ?? bundle.record.session_id)
        : undefined
      const parent = bundle.record.trajectory.parent_trajectory_id
      trajectories.push({
        record: {
          ...bundle.record,
          trajectory_id,
          ...(session_id ? { session_id } : {}),
          trajectory: {
            ...bundle.record.trajectory,
            ...(parent ? { parent_trajectory_id: trajectoryRemap.get(parent) ?? parent } : {}),
          },
        },
        steps: bundle.steps.map((step) => ({
          ...step,
          trajectory_id,
          ...(session_id ? { session_id } : {}),
        })),
      })
    }
    for (const extension of doc.extensions) {
      extensions.push({
        ...extension,
        ...(extension.session_id ? { session_id: sessionRemap.get(extension.session_id) ?? extension.session_id } : {}),
        ...(extension.trajectory_id
          ? { trajectory_id: trajectoryRemap.get(extension.trajectory_id) ?? extension.trajectory_id }
          : {}),
      })
    }
  }

  return {
    meta: {
      schema_version: "ATIF-v2.0",
      document_type: "trajectories",
      create_time: nowTimestamp(),
    },
    sessions,
    trajectories,
    extensions,
  }
}

export function serializeDocument(doc: AtifDocument): unknown[] {
  const rows: unknown[] = [{ type: "meta", meta: doc.meta }]
  for (const session of doc.sessions) rows.push(session)
  for (const bundle of doc.trajectories) {
    rows.push(bundle.record)
    for (const step of bundle.steps) rows.push(step)
  }
  for (const extension of doc.extensions) rows.push(extension)
  return rows
}

export function sourceExtension(data: Record<string, unknown>): ExtensionRecord {
  return {
    type: "extension",
    extension: {
      namespace: TRACEKIT_SOURCE_NAMESPACE,
      data,
    },
  }
}

export function normalizeAnthropicUsage(usage: Record<string, unknown> | undefined): StepMetrics | undefined {
  if (!usage) return undefined
  const input = typeof usage.input_tokens === "number" ? usage.input_tokens : 0
  const cacheRead = typeof usage.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0
  const cacheWrite = typeof usage.cache_creation_input_tokens === "number" ? usage.cache_creation_input_tokens : 0
  const output = typeof usage.output_tokens === "number" ? usage.output_tokens : undefined
  const reasoning =
    isRecordNumber(usage.output_tokens_details, "thinking_tokens") ??
    (typeof usage.thinking_tokens === "number" ? usage.thinking_tokens : undefined)
  const metrics: StepMetrics = {
    input_tokens: input + cacheRead + cacheWrite,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
  }
  if (output !== undefined) metrics.output_tokens = output
  if (reasoning !== undefined) metrics.reasoning_tokens = reasoning
  return metrics
}

function isRecordNumber(value: unknown, key: string): number | undefined {
  if (typeof value === "object" && value !== null && key in value) {
    const n = (value as Record<string, unknown>)[key]
    return typeof n === "number" ? n : undefined
  }
  return undefined
}

export function normalizeOpenAiUsage(usage: Record<string, unknown> | undefined): StepMetrics | undefined {
  if (!usage) return undefined
  const metrics: StepMetrics = {}
  if (typeof usage.input_tokens === "number") metrics.input_tokens = usage.input_tokens
  if (typeof usage.cached_input_tokens === "number") metrics.cache_read_tokens = usage.cached_input_tokens
  if (typeof usage.output_tokens === "number") metrics.output_tokens = usage.output_tokens
  if (typeof usage.reasoning_output_tokens === "number") metrics.reasoning_tokens = usage.reasoning_output_tokens
  return Object.keys(metrics).length > 0 ? metrics : undefined
}

export function normalizePiUsage(usage: Record<string, unknown> | undefined): StepMetrics | undefined {
  if (!usage) return undefined
  const input = typeof usage.input === "number" ? usage.input : 0
  const cacheRead = typeof usage.cacheRead === "number" ? usage.cacheRead : 0
  const cacheWrite = typeof usage.cacheWrite === "number" ? usage.cacheWrite : 0
  const output = typeof usage.output === "number" ? usage.output : undefined
  const metrics: StepMetrics = {
    input_tokens: input + cacheRead + cacheWrite,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
  }
  if (output !== undefined) metrics.output_tokens = output
  const cost = usage.cost
  if (typeof cost === "object" && cost !== null && typeof (cost as { total?: unknown }).total === "number") {
    metrics.cost_usd = (cost as { total: number }).total
    metrics.cost_source = "reported"
  } else if (typeof usage.cost === "number") {
    metrics.cost_usd = usage.cost
    metrics.cost_source = "reported"
  }
  metrics.extensions = {
    "io.github.mherzog4.tracekit.native_usage": { ...usage },
  }
  return metrics
}
