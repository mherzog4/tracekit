import { basename, join } from "node:path"
import { canonicalizeAction } from "../atif/canonical.ts"
import {
  actionPart,
  documentFromBundles,
  finalizeTrajectory,
  normalizePiUsage,
  reasoningPart,
  sourceExtension,
  textPart,
} from "../atif/document.ts"
import type { Action, ContentPart, Step, TrajectoryBundle } from "../atif/types.ts"
import { TRACEKIT_SOURCE_NAMESPACE } from "../atif/types.ts"
import { asBoolean, asString, isRecord, textFromUnknown } from "../util/json.ts"
import { readJsonlFile } from "../util/jsonl.ts"
import { encodePiProject, resolvePathKind, walkFiles } from "./discovery.ts"
import type { AdapterOptions, DiscoveredSession, HarnessAdapter, ParseResult } from "./types.ts"
import { homeDir } from "./types.ts"

interface PiEntry {
  type: string
  id?: string
  parentId?: string | null
  timestamp?: string
  version?: number
  cwd?: string
  parentSession?: string
  message?: Record<string, unknown>
  summary?: string
  fromId?: string
  usage?: Record<string, unknown>
  tokensBefore?: number
  firstKeptEntryId?: string
  provider?: string
  modelId?: string
}

function piRoot(options?: AdapterOptions): string {
  return process.env.PI_HOME ?? join(homeDir(options?.home), ".pi")
}

function leaves(entries: PiEntry[]): PiEntry[] {
  const parents = new Set(entries.map((entry) => entry.parentId).filter((id): id is string => Boolean(id)))
  return entries.filter((entry) => entry.id && !parents.has(entry.id))
}

function pathTo(entriesById: Map<string, PiEntry>, leaf: PiEntry): PiEntry[] {
  const path: PiEntry[] = []
  let cursor: PiEntry | undefined = leaf
  const seen = new Set<string>()
  while (cursor?.id && !seen.has(cursor.id)) {
    seen.add(cursor.id)
    path.push(cursor)
    cursor = cursor.parentId ? entriesById.get(cursor.parentId) : undefined
  }
  return path.reverse()
}

function assistantContent(message: Record<string, unknown>): { content: ContentPart[]; actions: Action[] } {
  const content: ContentPart[] = []
  const actions: Action[] = []
  const blocks = Array.isArray(message.content) ? message.content : typeof message.content === "string" ? [{ type: "text", text: message.content }] : []
  for (const block of blocks) {
    if (!isRecord(block)) continue
    const type = asString(block.type)
    if (type === "text" && typeof block.text === "string") content.push(textPart(block.text))
    else if ((type === "thinking" || type === "reasoning") && typeof (block.thinking ?? block.text) === "string") {
      content.push(reasoningPart(String(block.thinking ?? block.text)))
    } else if (type === "toolCall" || type === "tool_use" || type === "tool_call") {
      const actionId = asString(block.id) ?? asString(block.toolCallId) ?? `tool-${actions.length + 1}`
      const name = asString(block.name) ?? asString(block.toolName) ?? "unknown"
      const args = isRecord(block.arguments) ? block.arguments : isRecord(block.input) ? block.input : undefined
      const canonical = canonicalizeAction(name, args)
      actions.push({
        action_id: actionId,
        type: "tool",
        name,
        executor: "environment",
        ...(args ? { arguments: args } : {}),
        ...(canonical ? { canonical } : {}),
      })
      content.push(actionPart(actionId))
    }
  }
  return { content, actions }
}

function stepsFromPath(path: PiEntry[]): Step[] {
  const steps: Step[] = []
  let current: Step | undefined

  const close = () => {
    if (current) {
      steps.push(current)
      current = undefined
    }
  }

  for (const entry of path) {
    const timestamp = entry.timestamp
    if (entry.type === "compaction") {
      close()
      steps.push({
        step_id: steps.length + 1,
        source: "system",
        content: [textPart(entry.summary ?? "Context compacted")],
        compaction: {
          trigger: "limit",
          boundary: "replace",
          summary: entry.summary,
          ...(entry.tokensBefore !== undefined ? { tokens_before: entry.tokensBefore } : {}),
        },
        ...(entry.usage ? { metrics: normalizePiUsage(entry.usage) } : {}),
        ...(timestamp ? { start_time: timestamp, end_time: timestamp } : {}),
      })
      continue
    }
    if (entry.type === "branch_summary") {
      close()
      steps.push({
        step_id: steps.length + 1,
        source: "system",
        content: [textPart(entry.summary ?? "Branch summary")],
        ...(entry.usage ? { metrics: normalizePiUsage(entry.usage) } : {}),
        ...(timestamp ? { start_time: timestamp, end_time: timestamp } : {}),
        extensions: {
          [TRACEKIT_SOURCE_NAMESPACE]: { branch_summary: true, fromId: entry.fromId },
        },
      })
      continue
    }
    if (entry.type !== "message" || !entry.message) continue
    const role = asString(entry.message.role)
    if (role === "user") {
      close()
      steps.push({
        step_id: steps.length + 1,
        source: "user",
        content: [textPart(textFromUnknown(entry.message.content))],
        ...(timestamp ? { start_time: timestamp, end_time: timestamp } : {}),
      })
      continue
    }
    if (role === "system") {
      close()
      steps.push({
        step_id: steps.length + 1,
        source: "system",
        content: [textPart(textFromUnknown(entry.message.content) || JSON.stringify(entry.message.sections ?? {}))],
        ...(timestamp ? { start_time: timestamp, end_time: timestamp } : {}),
      })
      continue
    }
    if (role === "assistant") {
      close()
      const mapped = assistantContent(entry.message)
      const usage = isRecord(entry.message.usage) ? normalizePiUsage(entry.message.usage) : undefined
      current = {
        step_id: steps.length + 1,
        source: "agent",
        content: mapped.content,
        ...(mapped.actions.length > 0 ? { actions: mapped.actions, stop_reason: "tools" } : { stop_reason: asString(entry.message.stopReason) === "stop" ? "completed" : asString(entry.message.stopReason) }),
        ...(usage ? { metrics: usage } : {}),
        ...(timestamp ? { start_time: timestamp, end_time: timestamp } : {}),
        ...(asString(entry.message.model) ? { model: { name: asString(entry.message.model), provider: asString(entry.message.provider) } } : {}),
      }
      continue
    }
    if (role === "toolResult") {
      const actionId = asString(entry.message.toolCallId)
      const output = textFromUnknown(entry.message.content)
      const errored = asBoolean(entry.message.isError) ?? false
      const target = current ?? [...steps].reverse().find((step) => step.source === "agent")
      const action = target?.actions?.find((item) => item.action_id === actionId)
      if (action && target) {
        action.output = [textPart(output)]
        action.errored = errored
        if (timestamp) {
          action.end_time = timestamp
          target.end_time = timestamp
        }
      }
    }
  }
  close()
  return steps
}

export const piAdapter: HarnessAdapter = {
  id: "pi",

  async discover(options) {
    if (options?.path) {
      const kind = await resolvePathKind(options.path)
      if (kind === "file") return [{ harness: "pi", path: options.path }]
      if (kind === "directory") {
        const files = await walkFiles(options.path, (_p, name) => name.endsWith(".jsonl"))
        return files.map((path) => ({ harness: "pi" as const, path }))
      }
      throw new Error(`pi path not found: ${options.path}`)
    }
    const root = join(piRoot(options), "agent", "sessions")
    const files = await walkFiles(root, (_p, name) => name.endsWith(".jsonl"))
    let sessions: DiscoveredSession[] = files.map((path) => ({ harness: "pi", path }))
    if (options?.cwd) {
      const encoded = encodePiProject(options.cwd)
      sessions = sessions.filter((session) => session.path.includes(encoded))
    }
    return sessions
  },

  async parse(path, options): Promise<ParseResult> {
    const target = options?.path ?? path
    const parsed = await readJsonlFile(target)
    const warnings: string[] = []
    if (parsed.tornFinalLine) warnings.push(`Ignored torn final line in ${target}`)

    let header: PiEntry | undefined
    const entries: PiEntry[] = []
    for (const line of parsed.lines) {
      if (!isRecord(line.value)) continue
      const entry = line.value as unknown as PiEntry
      if (entry.type === "session") {
        header = entry
        continue
      }
      entries.push(entry)
    }

    const session_id = header?.id ?? basename(target).replace(/\.jsonl$/, "")
    const byId = new Map(entries.filter((entry) => entry.id).map((entry) => [entry.id as string, entry]))
    const leafEntries = leaves(entries)
    const orderedLeaves = leafEntries.length > 0 ? leafEntries : entries.slice(-1)
    // Last leaf in file order is the surviving trunk; earlier leaves are forks.
    const trunkLeaf = orderedLeaves[orderedLeaves.length - 1]
    const bundles: TrajectoryBundle[] = []

    const makeBundle = (leaf: PiEntry | undefined, trajectory_id: string, fork: boolean): TrajectoryBundle => {
      const pathEntries = leaf ? pathTo(byId, leaf) : entries
      const steps = stepsFromPath(pathEntries)
      const modelEntry = [...pathEntries].reverse().find((entry) => entry.type === "message" && entry.message?.role === "assistant")
      const modelName = asString(modelEntry?.message?.model)
      const provider = asString(modelEntry?.message?.provider)
      return finalizeTrajectory(
        trajectory_id,
        {
          agent: {
            name: "pi",
            ...(header?.version ? { version: String(header.version) } : {}),
            ...(modelName ? { model: { name: modelName, ...(provider ? { provider } : {}) } } : {}),
          },
          ...(header?.cwd ? { environments: [{ cwd: header.cwd }] } : {}),
          ...(fork
            ? {
                parent_trajectory_id: session_id,
                parent_reason: "fork",
                parent_steps_excluded: false,
              }
            : header?.parentSession
              ? { parent_reason: "fork" }
              : {}),
          extensions: {
            [TRACEKIT_SOURCE_NAMESPACE]: {
              harness: "pi",
              path: target,
              leaf_id: leaf?.id,
              native_usage_preserved: true,
            },
          },
        },
        steps,
        session_id,
      )
    }

    bundles.push(makeBundle(trunkLeaf, session_id, false))
    for (const leaf of orderedLeaves.slice(0, -1)) {
      bundles.push(makeBundle(leaf, `${session_id}#fork-${leaf.id}`, true))
    }

    return {
      harness: "pi",
      source_path: target,
      warnings,
      document: documentFromBundles(bundles, {
        sessions: [{ type: "session", session_id, session: { ...(header?.cwd ? { title: header.cwd } : {}) } }],
        extensions: [sourceExtension({ harness: "pi", path: target, version: header?.version ?? 3 })],
      }),
    }
  },
}
