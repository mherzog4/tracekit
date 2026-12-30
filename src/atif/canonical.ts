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

export interface CanonicalAction {
  type?: CanonicalActionType;
  reason?: string;
  mcp?: { server_name: string; tool_name: string; server_identifier?: string };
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
  file_write?: { path: string; operation?: "create" | "edit" | "append"; scope?: string };
  file_search?: { query: string; directory?: string };
  file_list?: { directory: string; glob_pattern?: string };
  search?: { query: string };
  web_fetch?: { url?: string };
  extension?: { namespace: string; data?: Record<string, unknown> };
  [key: string]: unknown;
}

const TOOL_MAP: Record<string, CanonicalActionType> = {
  bash: "shell_command",
  shell: "shell_command",
  exec_command: "shell_command",
  local_shell_call: "shell_command",
  run_terminal_cmd: "shell_command",
  read: "file_read",
  read_file: "file_read",
  write: "file_write",
  edit: "file_write",
  multiedit: "file_write",
  apply_patch: "file_write",
  strreplace: "file_write",
  str_replace: "file_write",
  grep: "file_search",
  glob: "file_list",
  ls: "file_list",
  list: "file_list",
  task: "subagent",
  agent: "subagent",
  spawn_agent: "subagent",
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
  const key = name.toLowerCase();
  const mapped = TOOL_MAP[key];
  if (!mapped) {
    if (key.startsWith("mcp__") || key.startsWith("mcp_")) {
      const parts = name.split("__");
      return {
        type: "mcp_tool",
        mcp: {
          server_name: parts[1] ?? "unknown",
          tool_name: parts[2] ?? name,
        },
      };
    }
    return undefined;
  }

  if (mapped === "shell_command") {
    const command =
      stringArg(args, "command") ?? stringArg(args, "cmd") ?? stringArg(args, "script") ?? "";
    return {
      type: "shell_command",
      shell_command: {
        command,
        ...(cwd ? { cwd } : {}),
        ...(stringArg(args, "workdir") ? { cwd: stringArg(args, "workdir") } : {}),
      },
    };
  }
  if (mapped === "file_read") {
    const path = stringArg(args, "path") ?? stringArg(args, "file_path") ?? "";
    return { type: "file_read", file_read: { path, scope: "workspace" } };
  }
  if (mapped === "file_write") {
    const path = stringArg(args, "path") ?? stringArg(args, "file_path") ?? "";
    const operation = key === "write" ? "create" : "edit";
    return { type: "file_write", file_write: { path, operation, scope: "workspace" } };
  }
  if (mapped === "file_search") {
    return {
      type: "file_search",
      file_search: {
        query: stringArg(args, "pattern") ?? stringArg(args, "query") ?? "",
        ...(stringArg(args, "path") ? { directory: stringArg(args, "path") } : {}),
      },
    };
  }
  if (mapped === "file_list") {
    return {
      type: "file_list",
      file_list: {
        directory: stringArg(args, "path") ?? stringArg(args, "directory") ?? ".",
        ...(stringArg(args, "pattern") ? { glob_pattern: stringArg(args, "pattern") } : {}),
      },
    };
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
    return { type: "search", search: { query: stringArg(args, "query") ?? "" } };
  }
  return { type: mapped };
}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}
