import { join } from "node:path"
import { canonicalizeAction } from "../atif/canonical.ts"
import {
  actionPart,
  documentFromBundles,
  finalizeTrajectory,
  normalizeAnthropicUsage,
  reasoningPart,
  sourceExtension,
  textPart,
} from "../atif/document.ts"
import type { Action, ContentPart, Step, StepMetrics, TrajectoryBundle } from "../atif/types.ts"
import { TRACEKIT_SOURCE_NAMESPACE } from "../atif/types.ts"
import { asBoolean, asString, isRecord, textFromUnknown } from "../util/json.ts"
import { readJsonlFile } from "../util/jsonl.ts"
import { encodeClaudeProject, listDir, pathExists, resolvePathKind, walkFiles } from "./discovery.ts"
import type { AdapterOptions, DiscoveredSession, HarnessAdapter, ParseResult } from "./types.ts"
import { homeDir } from "./types.ts"

interface ClaudeLine {
  type?: string
  uuid?: string
  parentUuid?: string | null
  sessionId?: string
  timestamp?: string
  cwd?: string
  version?: string
  gitBranch?: string
  isSidechain?: boolean
  isMeta?: boolean
  isCompactSummary?: boolean
  message?: {
    id?: string
    role?: string
    model?: string
    content?: unknown
    usage?: Record<string, unknown>
    stop_reason?: string | null
  }
}

function claudeRoot(options?: AdapterOptions): string {
  return process.env.CLAUDE_CONFIG_DIR ?? join(homeDir(options?.home), ".claude")
}

function contentBlocks(content: unknown): Array<Record<string, unknown>> {
  if (typeof content === "string") return [{ type: "text", text: content }]
  if (!Array.isArray(content)) return []
  return content.filter(isRecord)
}

function mapStopReason(reason: string | null | undefined): string | undefined {
  if (!reason) return undefined
  if (reason === "tool_use") return "tools"
  if (reason === "end_turn" || reason === "stop") return "completed"
  if (reason === "max_tokens") return "max_tokens"
  return reason
}

async function parseClaudeFile(path: string, trajectory_id: string, parent?: { trajectory_id: string; reason: string }): Promise<{
  bundle: TrajectoryBundle
  warnings: string[]
  session_id?: string
  cwd?: string
}> {
  const parsed = await readJsonlFile(path)
  const warnings: string[] = []
  if (parsed.tornFinalLine) warnings.push(`Ignored torn final line in ${path}`)

  const steps: Step[] = []
  let session_id: string | undefined
  let cwd: string | undefined
  let version: string | undefined
  let model: string | undefined
  let gitBranch: string | undefined
  let currentAgent: {
    messageId: string
    start?: string
    end?: string
    content: ContentPart[]
    actions: Action[]
    metrics?: StepMetrics
    stop_reason?: string
    event_ids: string[]
  } | undefined

  const flushAgent = () => {
    if (!currentAgent) return
    const step: Step = {
      step_id: steps.length + 1,
      source: "agent",
      event_ids: currentAgent.event_ids,
      content: currentAgent.content,
      ...(currentAgent.actions.length > 0 ? { actions: currentAgent.actions } : {}),
      ...(currentAgent.start ? { start_time: currentAgent.start } : {}),
      ...(currentAgent.end ? { end_time: currentAgent.end } : {}),
      ...(currentAgent.metrics ? { metrics: currentAgent.metrics } : {}),
      ...(currentAgent.stop_reason ? { stop_reason: currentAgent.stop_reason } : {}),
    }
    steps.push(step)
    currentAgent = undefined
  }

  const attachToolResult = (block: Record<string, unknown>, timestamp?: string, eventId?: string) => {
    const actionId = asString(block.tool_use_id)
    if (!actionId) return
    const output = textFromUnknown(block.content)
    const errored = asBoolean(block.is_error) ?? false
    const apply = (step: Step | undefined) => {
      const action = step?.actions?.find((item) => item.action_id === actionId)
      if (!action || !step) return false
      action.output = [textPart(output)]
      action.errored = errored
      if (timestamp) {
        action.end_time = timestamp
        step.end_time = timestamp
      }
      if (eventId) action.event_ids = [...(action.event_ids ?? []), eventId]
      if (action.canonical?.shell_command && errored && action.canonical.shell_command.exit_code === undefined) {
        action.canonical.shell_command.exit_code = 1
      }
      return true
    }
    if (currentAgent) {
      const fake: Step = { step_id: 0, source: "agent", actions: currentAgent.actions, end_time: currentAgent.end }
      if (apply(fake)) {
        currentAgent.end = fake.end_time
        return
      }
    }
    for (let i = steps.length - 1; i >= 0; i--) {
      if (apply(steps[i])) return
    }
    warnings.push(`Unmatched tool_result ${actionId} in ${path}`)
  }

  for (const line of parsed.lines) {
    if (!isRecord(line.value)) continue
    const row = line.value as ClaudeLine
    session_id = row.sessionId ?? session_id
    cwd = row.cwd ?? cwd
    version = row.version ?? version
    gitBranch = row.gitBranch ?? gitBranch
    const timestamp = row.timestamp
    const uuid = row.uuid ?? `line-${line.line}`

    if (row.type === "assistant" && row.message) {
      model = row.message.model ?? model
      const messageId = row.message.id ?? uuid
      if (!currentAgent || currentAgent.messageId !== messageId) {
        flushAgent()
        currentAgent = {
          messageId,
          start: timestamp,
          end: timestamp,
          content: [],
          actions: [],
          event_ids: [],
        }
      }
      currentAgent.end = timestamp ?? currentAgent.end
      currentAgent.event_ids.push(uuid)
      const usage = normalizeAnthropicUsage(row.message.usage)
      if (usage) {
        currentAgent.metrics = { ...usage, ...(row.message.id ? { response_id: row.message.id } : {}) }
      }
      const stop = mapStopReason(row.message.stop_reason)
      if (stop) currentAgent.stop_reason = stop

      for (const block of contentBlocks(row.message.content)) {
        const type = asString(block.type)
        if (type === "text" && typeof block.text === "string") {
          currentAgent.content.push(textPart(block.text))
        } else if (type === "thinking" && typeof block.thinking === "string") {
          currentAgent.content.push(
            reasoningPart(block.thinking, {
              ...(typeof block.signature === "string" ? { signature: block.signature } : {}),
            }),
          )
        } else if (type === "redacted_thinking") {
          currentAgent.content.push({
            type: "reasoning",
            reasoning: typeof block.data === "string" ? { signature: block.data } : {},
          })
        } else if (type === "tool_use") {
          const actionId = asString(block.id) ?? `${uuid}-tool`
          const name = asString(block.name) ?? "unknown"
          const args = isRecord(block.input) ? block.input : undefined
          const canonical = canonicalizeAction(name, args, cwd ? { cwd } : undefined)
          const action: Action = {
            action_id: actionId,
            event_ids: [uuid],
            type: "tool",
            name,
            executor: name.startsWith("mcp__") ? "external" : "environment",
            ...(args ? { arguments: args } : {}),
            ...(canonical ? { canonical } : {}),
            ...(timestamp ? { start_time: timestamp } : {}),
          }
          currentAgent.actions.push(action)
          currentAgent.content.push(actionPart(actionId))
        }
      }
      continue
    }

    if (row.type === "user" && row.message) {
      const blocks = contentBlocks(row.message.content)
      const toolResults = blocks.filter((block) => block.type === "tool_result")
      if (toolResults.length > 0) {
        for (const block of toolResults) attachToolResult(block, timestamp, uuid)
        continue
      }
      flushAgent()
      const text = typeof row.message.content === "string" ? row.message.content : textFromUnknown(row.message.content)
      const source = row.isCompactSummary || row.isMeta ? "system" : "user"
      steps.push({
        step_id: steps.length + 1,
        source,
        event_ids: [uuid],
        content: [textPart(text)],
        ...(timestamp ? { start_time: timestamp, end_time: timestamp } : {}),
        ...(row.isCompactSummary
          ? { compaction: { trigger: "limit", boundary: "replace", summary: text } }
          : {}),
      })
      continue
    }

    if (row.type === "system") {
      flushAgent()
      const text = isRecord(line.value) ? textFromUnknown((line.value as { message?: unknown; content?: unknown }).content ?? (line.value as { message?: unknown }).message) : ""
      if (text) {
        steps.push({
          step_id: steps.length + 1,
          source: "system",
          event_ids: [uuid],
          content: [textPart(text)],
          ...(timestamp ? { start_time: timestamp, end_time: timestamp } : {}),
        })
      }
    }
  }
  flushAgent()

  const bundle = finalizeTrajectory(
    trajectory_id,
    {
      agent: {
        name: "claude-code",
        ...(version ? { version } : {}),
        ...(model ? { model: { name: model, provider: "anthropic" } } : {}),
      },
      ...(cwd
        ? {
            environments: [
              {
                cwd,
                ...(gitBranch ? { vcs: { system: "git", branch: gitBranch } } : {}),
              },
            ],
          }
        : {}),
      ...(parent
        ? {
            parent_trajectory_id: parent.trajectory_id,
            parent_reason: parent.reason,
          }
        : {}),
      extensions: {
        [TRACEKIT_SOURCE_NAMESPACE]: { harness: "claude-code", path },
      },
    },
    steps,
    session_id,
  )

  return { bundle, warnings, session_id, cwd }
}

export const claudeCodeAdapter: HarnessAdapter = {
  id: "claude-code",

  async discover(options) {
    if (options?.path) {
      const kind = await resolvePathKind(options.path)
      if (kind === "file") return [{ harness: "claude-code", path: options.path }]
      if (kind === "directory") {
        const files = await walkFiles(options.path, (path, name) => name.endsWith(".jsonl") && !path.includes("/subagents/"))
        return files.map((path) => ({ harness: "claude-code" as const, path }))
      }
      throw new Error(`Claude Code path not found: ${options.path}`)
    }
    const root = join(claudeRoot(options), "projects")
    const files = await walkFiles(root, (_path, name) => name.endsWith(".jsonl") && !name.includes("/subagents/"))
    const sessions: DiscoveredSession[] = []
    for (const path of files) {
      if (path.includes("/subagents/")) continue
      sessions.push({ harness: "claude-code", path })
    }
    if (options?.cwd) {
      const encoded = encodeClaudeProject(options.cwd)
      return sessions.filter((session) => session.path.includes(`/${encoded}/`) || session.path.includes(`\\${encoded}\\`))
    }
    return sessions
  },

  async parse(path, options): Promise<ParseResult> {
    const target = options?.path ?? path
    const sessionIdGuess = target.split(/[\\/]/).pop()?.replace(/\.jsonl$/, "") ?? "claude-session"
    const root = await parseClaudeFile(target, sessionIdGuess)
    const bundles = [root.bundle]
    const warnings = [...root.warnings]

    const subagentDir = target.replace(/\.jsonl$/, "") + "/subagents"
    if (await pathExists(subagentDir)) {
      const names = await listDir(subagentDir)
      for (const name of names.filter((item) => item.endsWith(".jsonl")).sort()) {
        const childId = name.replace(/\.jsonl$/, "")
        const child = await parseClaudeFile(join(subagentDir, name), childId, {
          trajectory_id: root.bundle.record.trajectory_id,
          reason: "subagent",
        })
        bundles.push(child.bundle)
        warnings.push(...child.warnings)
      }
    }

    return {
      harness: "claude-code",
      source_path: target,
      warnings,
      document: documentFromBundles(bundles, {
        sessions: root.session_id
          ? [{ type: "session", session_id: root.session_id, session: { ...(root.cwd ? { title: root.cwd } : {}) } }]
          : [],
        extensions: [
          sourceExtension({
            harness: "claude-code",
            path: target,
            torn_final_line: warnings.some((warning) => warning.includes("torn")),
          }),
        ],
      }),
    }
  },
}
