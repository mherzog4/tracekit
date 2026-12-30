import { Effect, ParseResult, Schema, Stream } from "effect"
import { AtifRecordSchema, STRICT_PARSE_OPTIONS } from "./schema.ts"
import type {
  Action,
  AtifDocument,
  AtifRecord,
  CanonicalAction,
  ContentPart,
  DocumentType,
  ExtensionRecord,
  SessionRecord,
  StepRecord,
  TrajectoryBundle,
  TrajectoryRecord,
} from "./types.ts"
import { CANONICAL_VARIANTS } from "./types.ts"
import { parseJsonlText } from "../util/jsonl.ts"
import { isRecord } from "../util/json.ts"

export interface ValidationIssue {
  line?: number
  path?: string
  message: string
}

export interface ValidationResult {
  ok: boolean
  document_type?: DocumentType
  issues: ValidationIssue[]
  document?: AtifDocument
}

const decodeRecord = Schema.decodeUnknownSync(AtifRecordSchema)

function issue(message: string, line?: number, path?: string): ValidationIssue {
  return { message, ...(line !== undefined ? { line } : {}), ...(path ? { path } : {}) }
}

function formatParseError(error: unknown): string {
  if (ParseResult.isParseError(error)) {
    return ParseResult.TreeFormatter.formatErrorSync(error)
  }
  return error instanceof Error ? error.message : String(error)
}

function payloadKeys(part: ContentPart): string[] {
  const keys: string[] = []
  if (part.text !== undefined) keys.push("text")
  if (part.reasoning !== undefined) keys.push("reasoning")
  if (part.data !== undefined) keys.push("data")
  if (part.source !== undefined) keys.push("source")
  if (part.action_id !== undefined) keys.push("action_id")
  return keys
}

function checkContentPart(part: ContentPart, line: number, path: string, trajectories: boolean, issues: ValidationIssue[]) {
  const keys = payloadKeys(part)
  if (keys.length !== 1) {
    issues.push(issue(`ContentPart must populate exactly one payload field, found [${keys.join(", ")}]`, line, path))
    return
  }
  if (trajectories && !part.type) {
    issues.push(issue("ContentPart.type is required in trajectories documents", line, path))
  }
  const expected: Record<string, string> = {
    text: "text",
    reasoning: "reasoning",
    data: "data",
    image: "source",
    audio: "source",
    video: "source",
    document: "source",
    action: "action_id",
  }
  if (part.type && expected[part.type] && keys[0] !== expected[part.type]) {
    issues.push(issue(`ContentPart.type ${part.type} does not match payload ${keys[0]}`, line, path))
  }
  if (path.includes(".output") && part.type === "action") {
    issues.push(issue("Action.output must not contain action ContentParts", line, path))
  }
}

function canonicalVariants(canonical: CanonicalAction): string[] {
  return CANONICAL_VARIANTS.filter((key) => canonical[key] !== undefined)
}

function checkCanonical(canonical: CanonicalAction, line: number, path: string, trajectories: boolean, issues: ValidationIssue[]) {
  const variants = canonicalVariants(canonical)
  if (variants.length > 1) {
    issues.push(issue(`CanonicalAction must populate at most one semantic variant, found [${variants.join(", ")}]`, line, path))
  }
  if (trajectories) {
    if (!canonical.type) {
      issues.push(issue("CanonicalAction.type is required in trajectories documents", line, path))
    } else if (canonical.type === "mcp_tool") {
      if (!canonical.mcp) issues.push(issue("canonical.type mcp_tool requires canonical.mcp", line, path))
      if (variants.length > 0) {
        issues.push(issue("canonical.type mcp_tool must not populate a semantic variant", line, path))
      }
    } else if (variants.length !== 1 || canonical.type !== variants[0]) {
      issues.push(issue(`CanonicalAction.type ${canonical.type} requires a matching ${canonical.type} payload`, line, path))
    }
  }
  if (canonical.multi && Array.isArray(canonical.multi.actions)) {
    for (const [i, nested] of canonical.multi.actions.entries()) {
      if (nested && typeof nested === "object") {
        checkCanonical(nested as CanonicalAction, line, `${path}.multi.actions[${i}]`, trajectories, issues)
      } else {
        issues.push(issue("canonical.multi.actions entries must be CanonicalAction objects", line, path))
      }
    }
  }
}

function checkMetrics(metrics: { input_tokens?: number; output_tokens?: number; cache_read_tokens?: number; cache_write_tokens?: number; reasoning_tokens?: number } | undefined, line: number, path: string, issues: ValidationIssue[]) {
  if (!metrics) return
  if ((metrics.cache_read_tokens !== undefined || metrics.cache_write_tokens !== undefined) && metrics.input_tokens === undefined) {
    issues.push(issue("input_tokens is required when cache token fields are set", line, path))
  }
  if (metrics.reasoning_tokens !== undefined && metrics.output_tokens === undefined) {
    issues.push(issue("output_tokens is required when reasoning_tokens is set", line, path))
  }
  if (metrics.input_tokens !== undefined) {
    const cached = (metrics.cache_read_tokens ?? 0) + (metrics.cache_write_tokens ?? 0)
    if (metrics.input_tokens < cached) {
      issues.push(issue("Inclusive token invariant violated: input_tokens < cache_read + cache_write", line, path))
    }
  }
  if (metrics.output_tokens !== undefined && metrics.reasoning_tokens !== undefined && metrics.output_tokens < metrics.reasoning_tokens) {
    issues.push(issue("Inclusive token invariant violated: output_tokens < reasoning_tokens", line, path))
  }
}

function checkAction(action: Action, line: number, path: string, trajectories: boolean, issues: ValidationIssue[]) {
  for (const [i, part] of (action.output ?? []).entries()) {
    checkContentPart(part, line, `${path}.output[${i}]`, trajectories, issues)
  }
  if (action.canonical) checkCanonical(action.canonical, line, `${path}.canonical`, trajectories, issues)
  checkMetrics(action.metrics, line, `${path}.metrics`, issues)
  if (action.error && action.errored === false) {
    issues.push(issue("Action.error implies errored=true", line, path))
  }
}

export function decodeAtifRecord(value: unknown): AtifRecord {
  return decodeRecord(value, STRICT_PARSE_OPTIONS) as AtifRecord
}

export function validateRecords(records: Array<{ line: number; value: unknown }>): ValidationResult {
  const issues: ValidationIssue[] = []
  if (records.length === 0) {
    return { ok: false, issues: [issue("ATIF document is empty")] }
  }

  let documentType: DocumentType | undefined
  const sessions = new Map<string, SessionRecord>()
  const trajectories = new Map<string, TrajectoryBundle>()
  const actionIds = new Map<string, Set<string>>()
  const extensions: ExtensionRecord[] = []
  const sessionOrder: SessionRecord[] = []
  let meta: AtifDocument["meta"] | undefined
  let seenNonMeta = false
  let seenTrajectory = false

  for (const record of records) {
    let decoded: AtifRecord
    try {
      decoded = decodeAtifRecord(record.value)
    } catch (error) {
      issues.push(issue(formatParseError(error), record.line))
      continue
    }

    if (record.line === records[0]?.line && decoded.type !== "meta") {
      issues.push(issue("Line 1 MUST be a meta record", record.line))
    }

    if (decoded.type === "meta") {
      if (seenNonMeta) {
        issues.push(issue("meta records are only valid on line 1 for trajectories documents", record.line))
      }
      if (decoded.meta.schema_version !== "ATIF-v2.0") {
        issues.push(issue(`Unsupported schema_version ${decoded.meta.schema_version}`, record.line))
      }
      documentType = decoded.meta.document_type
      meta = decoded.meta
      continue
    }

    seenNonMeta = true
    if (!documentType) {
      issues.push(issue("Body record appeared before meta header", record.line))
      continue
    }

    if (documentType === "trajectories") {
      if (decoded.type === "event") {
        issues.push(issue(`Record type ${decoded.type} is not allowed in trajectories documents`, record.line))
        continue
      }
    } else if (decoded.type === "session" || decoded.type === "trajectory" || decoded.type === "step") {
      issues.push(issue(`Record type ${decoded.type} is not allowed in events documents`, record.line))
      continue
    }

    if (decoded.type === "session") {
      if (seenTrajectory) {
        issues.push(issue("session records MUST precede trajectory records for that session_id", record.line))
      }
      sessions.set(decoded.session_id, decoded)
      sessionOrder.push(decoded)
      continue
    }

    if (decoded.type === "trajectory") {
      seenTrajectory = true
      if (decoded.session_id && !sessions.has(decoded.session_id) && sessionOrder.length > 0) {
        issues.push(issue(`trajectory session_id ${decoded.session_id} has no preceding session record`, record.line))
      }
      if (trajectories.has(decoded.trajectory_id)) {
        issues.push(issue(`Duplicate trajectory_id ${decoded.trajectory_id}`, record.line))
      }
      if (decoded.trajectory.parent_steps_excluded) {
        const parent = decoded.trajectory.parent_trajectory_id
        if (!parent || !trajectories.has(parent)) {
          issues.push(issue("parent_steps_excluded requires parent trajectory earlier in the file", record.line))
        }
      }
      trajectories.set(decoded.trajectory_id, { record: decoded as TrajectoryRecord, steps: [] })
      actionIds.set(decoded.trajectory_id, new Set())
      continue
    }

    if (decoded.type === "step") {
      const bundle = trajectories.get(decoded.trajectory_id)
      if (!bundle) {
        issues.push(issue(`step references unknown trajectory_id ${decoded.trajectory_id}`, record.line))
        continue
      }
      if (decoded.session_id && bundle.record.session_id && decoded.session_id !== bundle.record.session_id) {
        issues.push(issue("step session_id must match parent trajectory session_id", record.line))
      }
      const step = (decoded as StepRecord).step
      const expected = (bundle.steps[bundle.steps.length - 1]?.step.step_id ?? (bundle.record.trajectory.first_step_id ?? 1) - 1) + 1
      if (bundle.steps.length === 0) {
        const first = bundle.record.trajectory.first_step_id ?? 1
        if (step.step_id !== first) {
          issues.push(issue(`first step_id must be ${first}, got ${step.step_id}`, record.line))
        }
      } else if (step.step_id !== expected) {
        issues.push(issue(`step_id must be contiguous ascending; expected ${expected}, got ${step.step_id}`, record.line))
      }
      for (const [i, part] of (step.content ?? []).entries()) {
        checkContentPart(part, record.line, `step.content[${i}]`, true, issues)
        if (part.type === "action" && part.action_id) {
          const found = (step.actions ?? []).some((action) => action.action_id === part.action_id)
          if (!found) issues.push(issue(`content action_id ${part.action_id} missing from step.actions`, record.line))
        }
      }
      const ids = actionIds.get(decoded.trajectory_id) ?? new Set()
      for (const [i, action] of (step.actions ?? []).entries()) {
        if (ids.has(action.action_id)) {
          issues.push(issue(`Duplicate action_id ${action.action_id} in trajectory ${decoded.trajectory_id}`, record.line))
        }
        ids.add(action.action_id)
        checkAction(action, record.line, `step.actions[${i}]`, true, issues)
      }
      actionIds.set(decoded.trajectory_id, ids)
      checkMetrics(step.metrics, record.line, "step.metrics", issues)
      bundle.steps.push(decoded as StepRecord)
      continue
    }

    if (decoded.type === "event") {
      const event = decoded.event
      const payloads = ["session", "trajectory", "step", "action"].filter((key) => event[key] !== undefined)
      if (payloads.length === 0 && event.branch === undefined) {
        issues.push(issue("event requires a session, trajectory, step, action, or branch payload", record.line))
      }
      if (payloads.length > 1) {
        issues.push(issue(`event must carry exactly one payload, found [${payloads.join(", ")}]`, record.line))
      }
      if (event.session !== undefined) {
        if (!decoded.session_id) issues.push(issue("session events require session_id", record.line))
        if (decoded.trajectory_id) issues.push(issue("session events must omit trajectory_id", record.line))
        if (event.branch !== undefined) issues.push(issue("session events must not carry branch", record.line))
      } else if (!decoded.trajectory_id) {
        issues.push(issue("non-session events require trajectory_id", record.line))
      }
      if (event.action !== undefined && event.branch !== undefined) {
        issues.push(issue("action events must not carry branch", record.line))
      }
      continue
    }

    if (decoded.type === "extension") {
      if (!decoded.extension.namespace || !isRecord(decoded.extension.data)) {
        issues.push(issue("extension requires namespace and object data", record.line))
      }
      extensions.push(decoded)
    }
  }

  if (!meta) {
    issues.push(issue("Missing meta header"))
  }

  if (documentType === "trajectories") {
    for (const bundle of trajectories.values()) {
      const declared = bundle.record.trajectory.step_count
      if (declared !== undefined && declared !== bundle.steps.length) {
        issues.push(issue(`trajectory ${bundle.record.trajectory_id} step_count ${declared} != ${bundle.steps.length} step records`))
      }
    }
  }

  const document: AtifDocument | undefined = meta
    ? {
        meta,
        sessions: sessionOrder,
        trajectories: [...trajectories.values()],
        extensions,
      }
    : undefined

  return {
    ok: issues.length === 0,
    ...(documentType ? { document_type: documentType } : {}),
    issues,
    ...(document ? { document } : {}),
  }
}

export function validateAtifText(text: string): ValidationResult {
  try {
    const parsed = parseJsonlText(text, { tolerateTornFinal: false })
    return validateRecords(parsed.lines.map((line) => ({ line: line.line, value: line.value })))
  } catch (error) {
    return { ok: false, issues: [issue(error instanceof Error ? error.message : String(error))] }
  }
}

export const validateAtifTextEffect = (text: string) => Effect.sync(() => validateAtifText(text))

export const validateAtifStream = (lines: Stream.Stream<string, Error>) =>
  Stream.runCollect(lines).pipe(
    Effect.map((chunk) => validateAtifText([...chunk].join("\n"))),
  )
