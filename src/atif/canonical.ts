export type CanonicalActionType =
  | "multi"
  | "subagent"
  | "message_send"
  | "message_read"
  | "elicitation"
  | "timer"
  | "synthetic_context"
  | "task_status"
  | "task_list"
  | "task_stop"
  | "shell_command"
  | "shell_send_input"
  | "script_exec"
  | "file_read"
  | "file_write"
  | "file_search"
  | "file_list"
  | "file_move"
  | "file_delete"
  | "search"
  | "web_fetch"
  | "skill_activate"
  | "skill_reference"
  | "skill_script"
  | "generate_media"
  | "mcp_tool"
  | "extension"
  | "resource_discovery";

export const CANONICAL_VARIANT_KEYS: readonly CanonicalActionType[] = [
  "multi",
  "subagent",
  "message_send",
  "message_read",
  "elicitation",
  "timer",
  "synthetic_context",
  "task_status",
  "task_list",
  "task_stop",
  "shell_command",
  "shell_send_input",
  "script_exec",
  "file_read",
  "file_write",
  "file_search",
  "file_list",
  "file_move",
  "file_delete",
  "search",
  "web_fetch",
  "skill_activate",
  "skill_reference",
  "skill_script",
  "generate_media",
  "extension",
  "resource_discovery",
];

export interface CanonicalMcpProvenance {
  server_name: string;
  tool_name: string;
  server_identifier?: string;
}

export interface CanonicalAction {
  type?: CanonicalActionType;
  reason?: string;
  mcp?: CanonicalMcpProvenance;
  multi?: { actions: CanonicalAction[] };
  subagent?: {
    trajectory_id?: string;
    uri?: string;
    agent_name?: string;
    prompt?: string;
  };
  shell_command?: {
    command: string;
    cwd?: string;
    exit_code?: number;
    timeout_sec?: number;
    task_id?: string;
  };
  file_read?: { path: string; scope?: string };
  file_write?: { path: string; operation?: "create" | "edit" | "append"; scope?: string; diff?: string };
  file_search?: { query: string; directory?: string };
  file_list?: { directory: string; glob_pattern?: string };
  file_move?: { source: string; destination: string };
  file_delete?: { path: string };
  search?: { query: string };
  web_fetch?: { url?: string };
  extension?: { namespace: string; data?: Record<string, unknown> };
  [key: string]: unknown;
}

const TOOL_MAP: Record<string, CanonicalActionType> = {
  bash: "shell_command",
  shell: "shell_command",
  exec: "shell_command",
  execute: "shell_command",
  exec_command: "shell_command",
  run_command: "shell_command",
  local_shell_call: "shell_command",
  run_terminal_cmd: "shell_command",
  read: "file_read",
  read_file: "file_read",
  write: "file_write",
  edit: "file_write",
  edit_file: "file_write",
  multiedit: "file_write",
  apply_patch: "file_write",
  notebookedit: "file_write",
  notebook_edit: "file_write",
  editnotebook: "file_write",
  strreplace: "file_write",
  str_replace: "file_write",
  search_replace: "file_write",
  grep: "file_search",
  grep_search: "file_search",
  codebase_search: "file_search",
  find: "file_search",
  glob: "file_list",
  glob_file_search: "file_list",
  ls: "file_list",
  list: "file_list",
  list_dir: "file_list",
  delete: "file_delete",
  delete_file: "file_delete",
  task: "subagent",
  agent: "subagent",
  spawn_agent: "subagent",
  run_subagent: "subagent",
  webfetch: "web_fetch",
  web_fetch: "web_fetch",
  websearch: "search",
  web_search: "search",
};

export function inferCanonical(
  name: string,
  args: Record<string, unknown>,
  cwd?: string,
): CanonicalAction | undefined {
  const mcp = parseMcpName(name);
  const lookupName = mcp?.tool_name ?? name;
  const overlay = inferSemantic(lookupName, args, cwd) ?? inferSemantic(name, args, cwd);
  if (mcp) {
    if (overlay) {
      return { ...overlay, mcp };
    }
    return { type: "mcp_tool", mcp };
  }
  return overlay;
}

export function canonicalOverlay(
  action: {
    name: string;
    arguments: Record<string, unknown>;
    exitCode?: number;
    childTrajectoryId?: string;
    canonical?: CanonicalAction;
  },
  cwd?: string,
): CanonicalAction | undefined {
  if (action.canonical && typeof action.canonical === "object") {
    return action.canonical;
  }
  const inferred = inferCanonical(action.name, action.arguments, cwd);
  if (!inferred) return undefined;
  if (inferred.shell_command && action.exitCode !== undefined) {
    inferred.shell_command.exit_code = action.exitCode;
  }
  if (inferred.subagent && action.childTrajectoryId) {
    inferred.subagent.trajectory_id = action.childTrajectoryId;
  }
  return inferred;
}

function inferSemantic(
  name: string,
  args: Record<string, unknown>,
  cwd?: string,
): CanonicalAction | undefined {
  const key = name.toLowerCase();
  const mapped = TOOL_MAP[key];
  if (!mapped) return undefined;

  if (mapped === "shell_command") {
    const command = commandFromArgs(args);
    if (!command) return undefined;
    const workdir = stringArg(args, "workdir") ?? stringArg(args, "cwd") ?? cwd;
    return {
      type: "shell_command",
      shell_command: {
        command,
        ...(workdir ? { cwd: workdir } : {}),
      },
    };
  }
  if (mapped === "file_read") {
    const path = pathFromArgs(args);
    if (!path) return undefined;
    return { type: "file_read", file_read: { path, scope: "workspace" } };
  }
  if (mapped === "file_write") {
    if (key === "apply_patch") {
      return patchCanonical(args);
    }
    const path = pathFromArgs(args) ?? stringArg(args, "notebook_path") ?? stringArg(args, "notebookPath");
    if (!path) return undefined;
    const operation = key === "write" ? "create" : "edit";
    return { type: "file_write", file_write: { path, operation, scope: "workspace" } };
  }
  if (mapped === "file_search") {
    const query = stringArg(args, "pattern") ?? stringArg(args, "query") ?? "";
    if (!query) return undefined;
    return {
      type: "file_search",
      file_search: {
        query,
        ...(stringArg(args, "path") ? { directory: stringArg(args, "path") } : {}),
      },
    };
  }
  if (mapped === "file_list") {
    return {
      type: "file_list",
      file_list: {
        directory:
          stringArg(args, "path") ??
          stringArg(args, "directory") ??
          stringArg(args, "target_directory") ??
          ".",
        ...(stringArg(args, "pattern") ?? stringArg(args, "glob_pattern")
          ? { glob_pattern: stringArg(args, "pattern") ?? stringArg(args, "glob_pattern") }
          : {}),
      },
    };
  }
  if (mapped === "file_delete") {
    const path = pathFromArgs(args);
    if (!path) return undefined;
    return { type: "file_delete", file_delete: { path } };
  }
  if (mapped === "subagent") {
    return {
      type: "subagent",
      subagent: {
        ...(stringArg(args, "prompt") ? { prompt: stringArg(args, "prompt") } : {}),
        ...(stringArg(args, "description") ? { agent_name: stringArg(args, "description") } : {}),
      },
    };
  }
  if (mapped === "web_fetch") {
    return { type: "web_fetch", web_fetch: { url: stringArg(args, "url") } };
  }
  if (mapped === "search") {
    const query = stringArg(args, "query") ?? "";
    if (!query) return undefined;
    return { type: "search", search: { query } };
  }
  return { type: mapped };
}

export function parseMcpName(name: string): CanonicalMcpProvenance | undefined {
  const trimmed = name.trim();
  if (trimmed.toLowerCase().startsWith("mcp__")) {
    const rest = trimmed.slice(5);
    const split = rest.indexOf("__");
    if (split <= 0 || split === rest.length - 2) return undefined;
    const server_name = rest.slice(0, split);
    const tool_name = rest.slice(split + 2);
    if (!server_name || !tool_name) return undefined;
    return { server_name, tool_name };
  }
  if (trimmed.toLowerCase().startsWith("mcp_")) {
    const rest = trimmed.slice(4);
    const split = rest.indexOf("_");
    if (split <= 0 || split === rest.length - 1) return undefined;
    return { server_name: rest.slice(0, split), tool_name: rest.slice(split + 1) };
  }
  return undefined;
}

export function commandFromArgs(args: Record<string, unknown>): string | undefined {
  return (
    commandText(args["command"]) ??
    commandText(args["cmd"]) ??
    commandText(args["script"]) ??
    commandText(args["action"]) ??
    commandText(args)
  );
}

function commandText(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  if (Array.isArray(value)) {
    const parts = value.filter((item): item is string => typeof item === "string" && item.length > 0);
    if (parts.length === 0) return undefined;
    const shell = parts[0]?.toLowerCase();
    if (parts.length >= 3 && (shell === "bash" || shell === "sh" || shell === "zsh") && parts[1] === "-lc") {
      return parts.slice(2).join(" ");
    }
    return parts.join(" ");
  }
  if (value !== null && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (rec === value && ("command" in rec || "cmd" in rec || "script" in rec)) {
      return commandText(rec["command"]) ?? commandText(rec["cmd"]) ?? commandText(rec["script"]);
    }
  }
  return undefined;
}

function pathFromArgs(args: Record<string, unknown>): string | undefined {
  return (
    stringArg(args, "path") ??
    stringArg(args, "file_path") ??
    stringArg(args, "filePath") ??
    stringArg(args, "target") ??
    stringArg(args, "target_file") ??
    stringArg(args, "targetFile") ??
    stringArg(args, "relative_workspace_path") ??
    stringArg(args, "filename")
  );
}

function patchCanonical(args: Record<string, unknown>): CanonicalAction | undefined {
  const patch =
    stringArg(args, "patch") ??
    stringArg(args, "input") ??
    stringArg(args, "diff") ??
    stringArg(args, "content") ??
    "";
  const ops = parsePatchOps(patch);
  if (ops.length === 0) {
    const path = pathFromArgs(args);
    if (!path) return undefined;
    return { type: "file_write", file_write: { path, operation: "edit", scope: "workspace" } };
  }
  if (ops.length === 1) return ops[0];
  return { type: "multi", multi: { actions: ops } };
}

function parsePatchOps(patch: string): CanonicalAction[] {
  if (!patch) return [];
  const ops: CanonicalAction[] = [];
  const lines = patch.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const parsed = line.match(/^\*\*\* (Add File|Update File|Delete File|Move File):\s+(.+)$/);
    if (!parsed) continue;
    const kind = parsed[1];
    const path = parsed[2]!.trim();
    if (!path) continue;
    if (kind === "Add File") {
      ops.push({ type: "file_write", file_write: { path, operation: "create", scope: "workspace" } });
    } else if (kind === "Delete File") {
      ops.push({ type: "file_delete", file_delete: { path } });
    } else if (kind === "Move File") {
      const dest = path.includes(" -> ") ? path.split(" -> ").map((part) => part.trim()) : [path, path];
      ops.push({
        type: "file_move",
        file_move: { source: dest[0] ?? path, destination: dest[1] ?? path },
      });
    } else {
      const next = lines[i + 1] ?? "";
      const move = next.match(/^\*\*\* Move to:\s+(.+)$/);
      if (move?.[1]) {
        ops.push({
          type: "file_move",
          file_move: { source: path, destination: move[1].trim() },
        });
      } else {
        ops.push({ type: "file_write", file_write: { path, operation: "edit", scope: "workspace" } });
      }
    }
  }
  if (ops.length > 0) return ops;

  const unified = [...patch.matchAll(/^\+\+\+ [ab]\/(.+)$/gm)].map((item) => item[1]!.trim()).filter(Boolean);
  const unique = [...new Set(unified)];
  return unique.map((path) => ({
    type: "file_write" as const,
    file_write: { path, operation: "edit" as const, scope: "workspace" },
  }));
}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
