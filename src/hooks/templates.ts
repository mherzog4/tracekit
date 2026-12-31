import type { HookScope, HookTarget } from "./types";
import { HOOK_STATUS_MESSAGE } from "./types";

export function defaultHookArgv(argv1 = process.argv[1], execPath = process.execPath): string[] {
  if (argv1?.endsWith("cli.ts")) return ["bun", argv1, "hook", "run"];
  if (argv1?.endsWith("cli.js")) return [execPath, argv1, "hook", "run"];
  if (argv1?.endsWith("tracekit") || argv1?.endsWith("tracekit.exe")) return [argv1, "hook", "run"];
  return ["tracekit", "hook", "run"];
}

export function hookRunArgv(base: string[], timeoutMs: number, extra: string[] = []): string[] {
  return [...base, "--timeout-ms", String(timeoutMs), ...extra];
}

export function shellCommand(argv: string[]): string {
  return argv.map(shellQuote).join(" ");
}

export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:=+-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function claudeSettingsSnippet(command: string, timeoutMs: number): Record<string, unknown> {
  return {
    hooks: {
      Stop: [
        {
          hooks: [
            {
              type: "command",
              command,
              timeout: Math.max(1, Math.ceil(timeoutMs / 1000) + 2),
              statusMessage: HOOK_STATUS_MESSAGE,
            },
          ],
        },
      ],
    },
  };
}

export function codexHooksSnippet(command: string, timeoutMs: number): Record<string, unknown> {
  return {
    description: HOOK_STATUS_MESSAGE,
    hooks: {
      Stop: [
        {
          hooks: [
            {
              type: "command",
              command,
              timeout: Math.max(1, Math.ceil(timeoutMs / 1000) + 2),
              statusMessage: HOOK_STATUS_MESSAGE,
            },
          ],
        },
      ],
    },
  };
}

export function piExtensionSource(argv: string[]): string {
  return `// TraceKit post-run hook. Reporting only unless TRACEKIT_HOOK_FEEDBACK=1.
import { spawn } from "node:child_process";

const ARGV = ${JSON.stringify(argv)};

export default function (pi) {
  let continuedThisCycle = false;

  pi.on("agent_settled", async (_event, ctx) => {
    continuedThisCycle = false;
    const sessionPath = ctx.sessionManager.getSessionFile();
    if (!sessionPath) return;
    await runTracekit(sessionPath, false);
  });

  pi.on("agent_before_settle", async (_event, ctx) => {
    if (process.env.TRACEKIT_HOOK_FEEDBACK !== "1") return;
    if (continuedThisCycle) return;
    const sessionPath = ctx.sessionManager.getSessionFile();
    if (!sessionPath) return;
    const summary = await runTracekit(sessionPath, true);
    if (summary && summary.decision === "block" && typeof summary.reason === "string") {
      continuedThisCycle = true;
      return {
        entries: [
          {
            type: "custom_message",
            customType: "tracekit-hook",
            content: summary.reason,
            display: false,
          },
        ],
        continue: true,
      };
    }
  });
}

function runTracekit(sessionPath, feedback) {
  const args = ARGV.slice(1).concat(["--harness", "pi", "--path", sessionPath]);
  if (feedback) args.push("--feedback");
  return new Promise((resolve) => {
    const child = spawn(ARGV[0], args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.on("error", () => resolve(undefined));
    child.on("close", () => {
      try {
        resolve(JSON.parse(stdout));
      } catch {
        resolve(undefined);
      }
    });
  });
}
`;
}

export function herdrPluginManifest(): string {
  return `id = "tracekit.post-run"
name = "TraceKit post-run"
version = "0.1.0"
min_herdr_version = "0.7.0"
description = "Analyze a completed agent session with TraceKit after a pane is done"
platforms = ["linux", "macos"]

[[events]]
on = "pane.agent_status_changed"
command = ["sh", "on-agent-done.sh"]
`;
}

export function herdrHookScript(command: string): string {
  return `#!/bin/sh
# TraceKit herdr post-run hook. Fail open: never block the pane.
status=""
session_path=""
session_id=""
agent=""
payload="\${HERDR_PLUGIN_EVENT_JSON:-}"
if [ -n "$payload" ]; then
  status=$(printf '%s' "$payload" | sed -n 's/.*"agent_status"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')
  session_path=$(printf '%s' "$payload" | sed -n 's/.*"agent_session_path"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')
  if [ -z "$session_path" ]; then
    session_path=$(printf '%s' "$payload" | sed -n 's/.*"transcript_path"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')
  fi
  session_id=$(printf '%s' "$payload" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')
  if [ -z "$session_id" ]; then
    session_id=$(printf '%s' "$payload" | sed -n 's/.*"agent_session_id"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')
  fi
  agent=$(printf '%s' "$payload" | sed -n 's/.*"agent"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p')
fi
if [ -n "$status" ] && [ "$status" != "done" ] && [ "$status" != "idle" ]; then
  exit 0
fi
if [ -z "$session_path" ] && [ -n "\${HERDR_BIN_PATH:-}" ] && [ -n "\${HERDR_PANE_ID:-}" ]; then
  pane_json=$("\${HERDR_BIN_PATH}" pane get "\${HERDR_PANE_ID}" 2>/dev/null || true)
  if [ -n "$pane_json" ]; then
    printf '%s' "$pane_json" | ${command} >/dev/null || true
    exit 0
  fi
fi
if [ -n "$session_path" ]; then
  set -- --path "$session_path"
elif [ -n "$session_id" ]; then
  set -- --session-id "$session_id"
else
  printf '%s\\n' '{"ok":false,"command":"hook","warning":{"code":"missing_input","message":"herdr event did not include a session path"}}' >&2
  printf '%s\\n' '{}'
  exit 0
fi
case "$agent" in
  claude|claude-code) set -- "$@" --harness claude-code ;;
  codex|codex-cli) set -- "$@" --harness codex-cli ;;
  pi) set -- "$@" --harness pi ;;
  opencode) set -- "$@" --harness opencode ;;
  cursor|composer) set -- "$@" --harness cursor ;;
  devin) set -- "$@" --harness devin ;;
esac
${command} "$@" >/dev/null || true
exit 0
`;
}

export function isTracekitHookCommand(command: unknown, statusMessage?: unknown): boolean {
  if (typeof statusMessage === "string" && statusMessage === HOOK_STATUS_MESSAGE) return true;
  if (typeof command !== "string") return false;
  return (
    /(?:^|[\s'"/])tracekit(?:\.exe)?\s+hook\s+run(?:\s|$)/.test(command) ||
    /(?:cli\.(?:ts|js)|[/\\]tracekit(?:\.exe)?)\s+hook\s+run(?:\s|$)/.test(command)
  );
}

export function targetPaths(target: HookTarget, scope: HookScope, home: string, cwd: string): string[] {
  if (target === "claude-code") {
    return [scope === "project" ? `${cwd}/.claude/settings.json` : `${home}/.claude/settings.json`];
  }
  if (target === "codex") {
    const root = scope === "project" ? `${cwd}/.codex` : `${home}/.codex`;
    return [`${root}/hooks.json`];
  }
  if (target === "pi") {
    return [
      scope === "project"
        ? `${cwd}/.pi/extensions/tracekit-hook.ts`
        : `${home}/.pi/agent/extensions/tracekit-hook.ts`,
    ];
  }
  const root =
    scope === "project" ? `${cwd}/.herdr/plugins/tracekit` : `${home}/.config/herdr/plugins/tracekit`;
  return [`${root}/herdr-plugin.toml`, `${root}/on-agent-done.sh`];
}
