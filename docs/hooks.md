# Post-run hooks

TraceKit can analyze one completed coding-agent session immediately after a run. The hook command updates only that session in the local store and prints a concise redacted JSON summary. Hooks stay on the local machine: they never send session data over the network.

Hooks default to reporting only. Feedback that asks an agent to continue is opt-in.

## Command

```bash
# Analyze one session from flags
tracekit hook --path ~/.claude/projects/<encoded-cwd>/<session>.jsonl --out .tracekit
tracekit hook run --path ./session.jsonl --harness claude-code --timeout-ms 10000

# Claude Code and Codex Stop hooks write JSON to stdin
tracekit hook run --timeout-ms 10000 < stop-payload.json

# Print, install, or remove optional integrations
tracekit hook print
tracekit hook install --target claude-code --target codex --target pi --target herdr
tracekit hook uninstall --target all
```

`tracekit hook` and `tracekit hook run` are equivalent.

| Flag | Meaning |
| --- | --- |
| `--path` | Session JSONL file. Overrides a path from the hook payload |
| `--harness` | `claude-code`, `codex-cli`, `pi`, `opencode`, `cursor`, or `devin` |
| `--session-id` | Resolve a local session when the payload has an id but no path |
| `--out` | Store directory. Default `.tracekit` |
| `--timeout-ms` | Time budget. Default `10000`. `0` fails open immediately |
| `--feedback` / `--continue-on-failure` | Opt in to a continuation request when findings exist |
| `--max-retries` | Maximum continuation requests per session. Default `1` |
| `--no-redact` | Print the raw summary. Default output is redacted |
| `--target` | Install/uninstall/print target: `claude-code`, `codex`, `pi`, `herdr`, or `all` |
| `--scope` | `user` (default) or `project` |

A successful run prints one JSON object:

```json
{
  "ok": true,
  "command": "hook",
  "action": "run",
  "harness": "claude-code",
  "session_id": "sess-cc-1",
  "finding_count": 1,
  "findings": [{ "detector": "hallucinated_path_or_tool", "severity": "medium", "evidence": "..." }],
  "wasted_tokens": 1200,
  "redacted": true,
  "feedback": false,
  "continue_requested": false
}
```

The command is idempotent. A second run on an unchanged source file reuses the cached session and findings.

## Fail-open behavior

Hooks fail open: a TraceKit error must not block the user's agent. `tracekit hook run` always exits `0`. On malformed input, a missing session, a parse failure, or a timeout, it writes a structured warning JSON object to stderr and a safe `{}` object to stdout.

```json
{ "ok": false, "command": "hook", "warning": { "code": "malformed_input", "message": "..." } }
```

## Loop guard

Continuation is off unless `--feedback` or `--continue-on-failure` is set. Even then, TraceKit refuses to ask the agent to continue when:

- the Stop payload has `"stop_hook_active": true`
- the same session fingerprint has already been continued `--max-retries` times

Claude Code and Codex both set `stop_hook_active` after a Stop hook continues a turn. TraceKit honors that flag and keeps its own retry counter in `.tracekit/hook-state.json`.

When a continuation is allowed, stdout includes:

```json
{ "decision": "block", "reason": "TraceKit found 1 failure mode(s): verification_skip. ..." }
```

Claude Code and Codex treat `decision: "block"` on `Stop` as "keep working". Reporting-only runs omit `decision`.

## Accepted payloads

TraceKit reads one JSON object from stdin, plus optional flags and environment variables.

Claude Code `Stop`:

```json
{
  "session_id": "abc123",
  "transcript_path": "/home/me/.claude/projects/demo/abc123.jsonl",
  "cwd": "/home/me/demo",
  "hook_event_name": "Stop",
  "stop_hook_active": false
}
```

Codex `Stop`:

```json
{
  "session_id": "cx-1",
  "turn_id": "turn-1",
  "transcript_path": "/home/me/.codex/sessions/2026/10/30/rollout-....jsonl",
  "cwd": "/home/me/demo",
  "hook_event_name": "Stop",
  "stop_hook_active": false
}
```

pi post-run:

```json
{
  "event": "agent_settled",
  "session_id": "pi-sess-1",
  "session_path": "/home/me/.pi/agent/sessions/--tmp-demo-app--/2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"
}
```

Also accepted: `PI_SESSION_FILE`, `PI_SESSION_ID`, and `HOOK_PAYLOAD` pointing at a JSON file.

herdr post-run:

```json
{
  "event": "pane.agent_status_changed",
  "pane_id": "w1:p1",
  "agent_status": "done",
  "agent": "claude",
  "agent_session_path": "/home/me/.claude/projects/demo/abc123.jsonl",
  "session_id": "abc123"
}
```

The herdr plugin also reads `HERDR_PLUGIN_EVENT_JSON`. Events whose `agent_status` is not `done` or `idle` are ignored.

## Install and uninstall

Install writes only TraceKit hook entries and leaves other hooks in place. Uninstall removes those TraceKit entries.

### Claude Code Stop hook

User scope writes `~/.claude/settings.json`. Project scope writes `.claude/settings.json`.

```bash
tracekit hook install --target claude-code
tracekit hook uninstall --target claude-code
```

The installed handler is a `Stop` command hook:

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "tracekit hook run --timeout-ms 10000",
            "timeout": 12,
            "statusMessage": "TraceKit post-run analysis"
          }
        ]
      }
    ]
  }
}
```

Manual uninstall: delete the TraceKit `Stop` handler from the same settings file.

### Codex Stop hook

User scope writes `$CODEX_HOME/hooks.json` or `~/.codex/hooks.json`. Project scope writes `.codex/hooks.json`.

```bash
tracekit hook install --target codex
tracekit hook uninstall --target codex
```

Codex `Stop` requires JSON on stdout. TraceKit always prints JSON, including the fail-open `{}` object.

Manual uninstall: delete the TraceKit `Stop` handler from `hooks.json`.

### pi post-run extension

User scope writes `~/.pi/agent/extensions/tracekit-hook.ts`. Project scope writes `.pi/extensions/tracekit-hook.ts`.

```bash
tracekit hook install --target pi
tracekit hook uninstall --target pi
```

The extension listens for `agent_settled` and runs `tracekit hook run --harness pi --path <session-file>`. Continuation stays off unless `TRACEKIT_HOOK_FEEDBACK=1`, in which case `agent_before_settle` may request one follow-up.

Manual uninstall: delete `tracekit-hook.ts` from the extensions directory.

### herdr post-run plugin

User scope writes `~/.config/herdr/plugins/tracekit/`. Project scope writes `.herdr/plugins/tracekit/`.

```bash
tracekit hook install --target herdr
herdr plugin link ~/.config/herdr/plugins/tracekit
tracekit hook uninstall --target herdr
herdr plugin unlink tracekit.post-run
```

The plugin listens for `pane.agent_status_changed`, ignores in-progress statuses, resolves `agent_session_path` from the event or `herdr pane get`, and runs TraceKit locally. The hook script always exits `0`.

Manual uninstall: unlink the plugin and delete the plugin directory.

## Print templates without installing

```bash
tracekit hook print --target claude-code
tracekit hook print --scope project
```

## Privacy

Hook analysis reads local session files and writes the local `.tracekit/` store. Summaries are redacted by default. No hook opens an HTTP connection or uploads a transcript. See [PRIVACY.md](../PRIVACY.md).
