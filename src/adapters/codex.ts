import { basename, join } from "node:path"
import { canonicalizeAction, extractExitCode, parseJsonArgs } from "../atif/canonical.ts"
import {
  actionPart,
  documentFromBundles,
  finalizeTrajectory,
  normalizeOpenAiUsage,
  reasoningPart,
  sourceExtension,
  textPart,
} from "../atif/document.ts"
import type { Action, ContentPart, Step, TrajectoryBundle } from "../atif/types.ts"
import { TRACEKIT_SOURCE_NAMESPACE } from "../atif/types.ts"
import { asString, isRecord, textFromUnknown } from "../util/json.ts"
import { readJsonlFile } from "../util/jsonl.ts"
import { resolvePathKind, walkFiles } from "./discovery.ts"
import type { AdapterOptions, DiscoveredSession, HarnessAdapter, ParseResult } from "./types.ts"
import { homeDir } from "./types.ts"

function codexHome(options?: AdapterOptions): string {
  return process.env.CODEX_HOME ?? join(homeDir(options?.home), ".codex")
}

function payloadOf(row: Record<string, unknown>): Record<string, unknown> {
  return isRecord(row.payload) ? row.payload : row
}

function messageText(payload: Record<string, unknown>): string {
  if (typeof payload.message === "string") return payload.message
  return textFromUnknown(payload.content)
}

function roleOf(payload: Record<string, unknown>): string | undefined {
  return asString(payload.role) ?? (payload.type === "agent_message" ? "assistant" : undefined)
}

export const codexAdapter: HarnessAdapter = {
  id: "codex",

  async discover(options) {
    if (options?.path) {
      const kind = await resolvePathKind(options.path)
      if (kind === "file") return [{ harness: "codex", path: options.path }]
      if (kind === "directory") {
        const files = await walkFiles(options.path, (_p, name) => name.endsWith(".jsonl") || name.endsWith(".jsonl.zst"))
        return files.map((path) => ({ harness: "codex" as const, path }))
      }
      throw new Error(`Codex path not found: ${options.path}`)
    }
    const home = codexHome(options)
    const files = [
      ...(await walkFiles(join(home, "sessions"), (_p, name) => name.startsWith("rollout-") && (name.endsWith(".jsonl") || name.endsWith(".jsonl.zst")))),
      ...(await walkFiles(join(home, "archived_sessions"), (_p, name) => name.endsWith(".jsonl") || name.endsWith(".jsonl.zst"))),
    ]
    const sessions: DiscoveredSession[] = files.map((path) => ({ harness: "codex", path }))
    return sessions
  },

  async parse(path, options): Promise<ParseResult> {
    const target = options?.path ?? path
    const parsed = await readJsonlFile(target)
    const warnings: string[] = []
    if (parsed.tornFinalLine) warnings.push(`Ignored torn final line in ${target}`)

    let session_id = basename(target).replace(/\.jsonl(\.zst)?$/, "")
    let cwd: string | undefined
    let source: string | undefined
    let model: string | undefined
    let version: string | undefined
    const steps: Step[] = []
    let current: Step | undefined
    const seenResponseKeys = new Set<string>()
    const pendingEventMessages: Array<{ role: string; text: string; timestamp?: string; key: string }> = []

    const closeCurrent = () => {
      if (!current) return
      steps.push(current)
      current = undefined
    }

    const actionsObserved = (step: Step | undefined): boolean =>
      Boolean(step?.actions?.length) && (step?.actions ?? []).every((action) => (action.output?.length ?? 0) > 0)

    const openAgent = (timestamp?: string, forceNew = false): Step => {
      if (!forceNew && current && current.source === "agent" && !actionsObserved(current)) return current
      closeCurrent()
      current = {
        step_id: steps.length + 1,
        source: "agent",
        content: [],
        actions: [],
        ...(timestamp ? { start_time: timestamp, end_time: timestamp } : {}),
      }
      return current
    }

    const openTurn = (sourceStep: "user" | "system", text: string, timestamp?: string, compaction?: Step["compaction"]) => {
      closeCurrent()
      steps.push({
        step_id: steps.length + 1,
        source: sourceStep,
        content: [textPart(text)],
        ...(timestamp ? { start_time: timestamp, end_time: timestamp } : {}),
        ...(compaction ? { compaction } : {}),
      })
    }

    // First pass: collect response_item message fingerprints so event_msg duplicates can be dropped.
    for (const line of parsed.lines) {
      if (!isRecord(line.value)) continue
      const row = line.value
      if (row.type !== "response_item") continue
      const payload = payloadOf(row)
      const kind = asString(payload.type) ?? asString(payload.role)
      if (kind === "message" || payload.role) {
        const role = roleOf(payload) ?? "assistant"
        const text = messageText(payload)
        if (text) seenResponseKeys.add(`${role}:${text}`)
      }
    }

    for (const line of parsed.lines) {
      if (!isRecord(line.value)) continue
      const row = line.value
      const timestamp = asString(row.timestamp)
      const type = asString(row.type)
      const payload = payloadOf(row)

      if (type === "session_meta") {
        session_id = asString(payload.id) ?? asString(payload.session_id) ?? session_id
        cwd = asString(payload.cwd) ?? cwd
        source = asString(payload.source) ?? source
        version = asString(payload.cli_version) ?? version
        continue
      }

      if (type === "turn_context") {
        model = asString(payload.model) ?? model
        cwd = asString(payload.cwd) ?? cwd
        continue
      }

      if (type === "compacted") {
        const summary = asString(payload.message) || "Context compacted"
        openTurn("system", summary, timestamp, {
          trigger: "limit",
          boundary: "replace",
          summary,
        })
        continue
      }

      if (type === "event_msg") {
        const eventType = asString(payload.type)
        if (eventType === "token_count") {
          const info = isRecord(payload.info) ? payload.info : payload
          const usage = isRecord(info.last_token_usage)
            ? info.last_token_usage
            : isRecord(info.total_token_usage)
              ? info.total_token_usage
              : undefined
          const metrics = normalizeOpenAiUsage(usage)
          if (metrics) {
            const step = current ?? [...steps].reverse().find((item) => item.source === "agent")
            if (step) step.metrics = { ...(step.metrics ?? {}), ...metrics }
          }
          continue
        }
        if (eventType === "user_message" || eventType === "agent_message") {
          const role = eventType === "user_message" ? "user" : "assistant"
          const text = asString(payload.message) ?? messageText(payload)
          const key = `${role}:${text}`
          if (text && seenResponseKeys.has(key)) continue
          pendingEventMessages.push({ role, text, timestamp, key })
          if (role === "user") openTurn("user", text, timestamp)
          else {
            const reuse = Boolean(current && current.source === "agent" && !actionsObserved(current))
            const step = openAgent(timestamp, !reuse)
            step.content = [...(step.content ?? []), textPart(text)]
            if (timestamp) step.end_time = timestamp
            if (!step.actions?.length) step.stop_reason = "completed"
          }
          continue
        }
        if (eventType === "task_complete") {
          if (current) current.stop_reason = current.stop_reason ?? "completed"
          continue
        }
        if (eventType === "turn_aborted") {
          if (current) current.stop_reason = "cancelled"
          continue
        }
        if (eventType === "context_compacted") continue
        continue
      }

      if (type !== "response_item") continue
      const itemType = asString(payload.type) ?? ""

      if (itemType === "message" || payload.role) {
        const role = roleOf(payload) ?? "assistant"
        const text = messageText(payload)
        if (role === "user" || role === "developer") {
          openTurn(role === "developer" ? "system" : "user", text, timestamp)
        } else {
          const forceNew = Boolean(current && actionsObserved(current))
          const step = openAgent(timestamp, forceNew)
          if (text) step.content = [...(step.content ?? []), textPart(text)]
          if (timestamp) step.end_time = timestamp
          if (payload.phase === "final_answer") step.stop_reason = "completed"
        }
        continue
      }

      if (itemType === "reasoning") {
        const step = openAgent(timestamp, Boolean(current && actionsObserved(current)))
        const summary = Array.isArray(payload.summary)
          ? payload.summary.map((item) => (isRecord(item) ? asString(item.text) ?? "" : "")).filter(Boolean).join("\n")
          : asString(payload.text) ?? ""
        const part: ContentPart = reasoningPart(summary || "[reasoning]", {
          summarized: Boolean(summary),
          ...(typeof payload.encrypted_content === "string" ? { signature: payload.encrypted_content } : {}),
        })
        step.content = [...(step.content ?? []), part]
        continue
      }

      if (itemType === "function_call" || itemType === "custom_tool_call") {
        const step = openAgent(timestamp, Boolean(current && actionsObserved(current)))
        const actionId = asString(payload.call_id) ?? `call-${line.line}`
        const name = asString(payload.name) ?? "unknown"
        const args = parseJsonArgs(payload.arguments ?? payload.input)
        const canonical = canonicalizeAction(name, args, cwd ? { cwd } : undefined)
        const action: Action = {
          action_id: actionId,
          type: "tool",
          name,
          executor: "environment",
          ...(args ? { arguments: args } : {}),
          ...(canonical ? { canonical } : {}),
          ...(timestamp ? { start_time: timestamp } : {}),
        }
        step.actions = [...(step.actions ?? []), action]
        step.content = [...(step.content ?? []), actionPart(actionId)]
        step.stop_reason = "tools"
        continue
      }

      if (itemType === "function_call_output" || itemType === "custom_tool_call_output") {
        const actionId = asString(payload.call_id)
        const output = textFromUnknown(payload.output)
        const exit = extractExitCode(output)
        const apply = (step: Step | undefined) => {
          const action = step?.actions?.find((item) => item.action_id === actionId)
          if (!action || !step) return false
          action.output = [textPart(output)]
          if (timestamp) {
            action.end_time = timestamp
            step.end_time = timestamp
          }
          if (exit !== undefined) {
            action.errored = exit !== 0
            if (action.canonical?.shell_command) action.canonical.shell_command.exit_code = exit
          } else if (/error|failed|not found/i.test(output)) {
            action.errored = true
          }
          return true
        }
        if (!apply(current)) {
          for (let i = steps.length - 1; i >= 0; i--) {
            if (apply(steps[i])) break
          }
        }
      }
    }
    closeCurrent()

    const parent_reason = source === "subagent" ? "subagent" : undefined
    const bundle: TrajectoryBundle = finalizeTrajectory(
      session_id,
      {
        agent: {
          name: "codex-cli",
          ...(version ? { version } : {}),
          ...(model ? { model: { name: model, provider: "openai" } } : {}),
        },
        ...(cwd ? { environments: [{ cwd }] } : {}),
        ...(parent_reason ? { parent_reason } : {}),
        extensions: {
          [TRACEKIT_SOURCE_NAMESPACE]: {
            harness: "codex",
            path: target,
            source: source ?? "cli",
            deduped_event_messages: pendingEventMessages.length,
          },
        },
      },
      steps,
      session_id,
    )

    return {
      harness: "codex",
      source_path: target,
      warnings,
      document: documentFromBundles([bundle], {
        sessions: [{ type: "session", session_id, session: { ...(cwd ? { title: cwd } : {}) } }],
        extensions: [sourceExtension({ harness: "codex", path: target, source: source ?? "cli" })],
      }),
    }
  },
}
