import type { CanonicalAction } from "./types.ts"
import { isRecord } from "../util/json.ts"

const SHELL_NAMES = new Set([
  "bash",
  "shell",
  "exec_command",
  "shell_command",
  "local_shell_call",
  "run_command",
  "run_terminal_cmd",
  "bash_command",
  "execute_bash",
])

const READ_NAMES = new Set(["read", "read_file", "readtoolcall"])
const WRITE_NAMES = new Set(["write", "edit", "multiedit", "apply_patch", "patch", "write_file", "edit_file", "edittoolcall", "str_replace_editor"])
const SEARCH_NAMES = new Set(["grep", "grep_search", "file_search"])
const LIST_NAMES = new Set(["glob", "ls", "list_dir", "file_list"])
const SUBAGENT_NAMES = new Set(["task", "agent", "spawn_agent", "invoke_subagent", "delegate_to_agent"])
const WEB_NAMES = new Set(["webfetch", "web_fetch", "fetch"])
const SEARCH_WEB_NAMES = new Set(["websearch", "web_search"])

function lower(name: string): string {
  return name.trim().toLowerCase()
}

function argString(args: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  if (!args) return undefined
  for (const key of keys) {
    const value = args[key]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}

export function canonicalizeAction(
  name: string,
  args: Record<string, unknown> | undefined,
  extras?: { cwd?: string; exit_code?: number },
): CanonicalAction | undefined {
  const n = lower(name)
  const mcp = parseMcpName(name)

  if (SHELL_NAMES.has(n) || n.endsWith("bash")) {
    const command = argString(args, ["command", "cmd", "script"]) ?? ""
    if (!command) return mcp ? { type: "mcp_tool", mcp } : undefined
    return {
      type: "shell_command",
      ...(mcp ? { mcp } : {}),
      shell_command: {
        command,
        ...(extras?.cwd || argString(args, ["cwd", "workdir", "working_directory"])
          ? { cwd: extras?.cwd ?? argString(args, ["cwd", "workdir", "working_directory"]) }
          : {}),
        ...(extras?.exit_code !== undefined ? { exit_code: extras.exit_code } : {}),
      },
    }
  }

  if (READ_NAMES.has(n)) {
    const path = argString(args, ["path", "file_path", "file", "target"])
    if (!path) return mcp ? { type: "mcp_tool", mcp } : undefined
    return {
      type: "file_read",
      ...(mcp ? { mcp } : {}),
      file_read: { scope: "workspace", path },
    }
  }

  if (WRITE_NAMES.has(n)) {
    const path = argString(args, ["path", "file_path", "file", "target"])
    if (!path) return mcp ? { type: "mcp_tool", mcp } : undefined
    const operation = n.includes("edit") || n.includes("patch") ? "edit" : n.includes("append") ? "append" : "create"
    return {
      type: "file_write",
      ...(mcp ? { mcp } : {}),
      file_write: {
        scope: "workspace",
        path,
        operation,
        ...(typeof args?.diff === "string" ? { diff: args.diff } : {}),
      },
    }
  }

  if (SEARCH_NAMES.has(n)) {
    const query = argString(args, ["pattern", "query", "regex"]) ?? ""
    return {
      type: "file_search",
      ...(mcp ? { mcp } : {}),
      file_search: {
        scope: "workspace",
        query,
        ...(argString(args, ["path", "directory"]) ? { directory: argString(args, ["path", "directory"]) } : {}),
      },
    }
  }

  if (LIST_NAMES.has(n)) {
    return {
      type: "file_list",
      ...(mcp ? { mcp } : {}),
      file_list: {
        scope: "workspace",
        directory: argString(args, ["path", "directory", "target_directory"]) ?? ".",
        ...(argString(args, ["glob", "pattern", "glob_pattern"])
          ? { glob_pattern: argString(args, ["glob", "pattern", "glob_pattern"]) }
          : {}),
      },
    }
  }

  if (SUBAGENT_NAMES.has(n)) {
    return {
      type: "subagent",
      ...(mcp ? { mcp } : {}),
      subagent: {
        ...(argString(args, ["prompt", "description", "task"])
          ? { prompt: argString(args, ["prompt", "description", "task"]) }
          : {}),
        ...(argString(args, ["subagent_type", "agent", "name"])
          ? { agent_name: argString(args, ["subagent_type", "agent", "name"]) }
          : {}),
      },
    }
  }

  if (WEB_NAMES.has(n)) {
    return {
      type: "web_fetch",
      web_fetch: { url: argString(args, ["url", "uri"]) ?? "" },
    }
  }

  if (SEARCH_WEB_NAMES.has(n)) {
    return {
      type: "search",
      search: { query: argString(args, ["query", "q"]) ?? "" },
    }
  }

  if (mcp) {
    return { type: "mcp_tool", mcp }
  }

  return undefined
}

export function parseMcpName(name: string): CanonicalAction["mcp"] | undefined {
  // Claude Code: mcp__server__tool
  const match = /^mcp__([^_].*?)__(.+)$/.exec(name)
  if (match?.[1] && match[2]) {
    return { server_name: match[1], tool_name: match[2] }
  }
  return undefined
}

export function parseJsonArgs(value: unknown): Record<string, unknown> | undefined {
  if (isRecord(value)) return value
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown
      return isRecord(parsed) ? parsed : { value: parsed }
    } catch {
      return { raw: value }
    }
  }
  return undefined
}

export function extractExitCode(output: string): number | undefined {
  const patterns = [
    /(?:exit(?:ed)?(?: with)?(?: code)?|status)\s*[:=]?\s*(-?\d+)/i,
    /Process exited with code\s+(-?\d+)/i,
    /exit_code["']?\s*[:=]\s*(-?\d+)/i,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(output)
    if (match?.[1]) return Number(match[1])
  }
  return undefined
}
