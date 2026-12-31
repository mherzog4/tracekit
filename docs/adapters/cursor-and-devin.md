# Cursor and Devin export adapters

TraceKit imports Cursor and Devin trajectories from local files. Neither adapter calls a vendor API, uploads session data, or reads cloud credentials.

Use an explicit file or directory:

```bash
bun src/cli.ts ingest --path test/fixtures/cursor/sess-cursor-1.jsonl --harness cursor --out .tracekit
bun src/cli.ts ingest --path test/fixtures/devin/sess-devin-1.json --harness devin --out .tracekit
bun src/cli.ts report --in .tracekit --format table
bun src/cli.ts export --in .tracekit --format atif --out trajectories.atif.jsonl
```

`--harness cursor` or `--harness devin` without `--path` scans the stable local locations below. Default `tracekit ingest` still discovers Claude Code, Codex CLI, pi, and opencode only, so a machine with Cursor installed does not mix those sessions into an unfiltered run. Both harnesses are registered in `src/adapters/registry.ts`, so `ingest`, `report`, `export`, `atlas`, `search`, and `hook` accept them.

## Cursor

Supported inputs:

| Format | Typical source | Notes |
| --- | --- | --- |
| Agent transcript JSONL | `~/.cursor/projects/<slug>/agent-transcripts/<id>/<id>.jsonl` | Lines are `{role, message.content[]}` plus optional `{type:"turn_ended"}`. Tool calls are present; tool results, timestamps, and token usage are often absent. |
| Subagent JSONL | `.../<id>/subagents/<sub-id>.jsonl` | Loaded with the parent transcript and linked from `Task` prompts when they match. |
| Composer / chat JSON | User-exported JSON with `messages`, `conversation`, or `bubbles` | Maps `tool_calls`, `role:"tool"` results, usage, and reported cost when those fields exist. |
| Markdown chat export | `## User` / `## Assistant` headings, optional YAML front matter | Tool blocks use `### Tool: <name>` plus `path:` / `command:` lines. |

Stable local discovery (`--harness cursor`):

- `~/.cursor/projects/*/agent-transcripts/**/*.jsonl` (`CURSOR_HOME` overrides `~/.cursor`)

Cursor IDE composer history also lives in SQLite `state.vscdb` files. TraceKit does not open those databases. Export the chat to JSON or Markdown, or point `--path` at agent transcripts.

Canonical mapping includes Cursor tool names already used by the overlay table: `run_terminal_cmd` → `shell_command`, `StrReplace` → `file_write`, `Read` → `file_read`, `Task` → `subagent`.

## Devin

Supported inputs:

| Format | Typical source | Notes |
| --- | --- | --- |
| ATIF v1.x JSON | `devin --export out.json` | Official Devin CLI export. TraceKit reads `steps[]`, `tool_calls`, `observation.results`, and step metrics, then writes ATIF v2.0. |
| Local transcripts | `~/.local/share/devin/cli/transcripts/*.json` | Same ATIF shape as `--export`. |
| Chat-message JSON / JSONL | Dumped `{role, content, tool_calls}` records | Pairs `role:"tool"` rows by `tool_call_id`. Flat Devin tool calls use `{id, name, arguments}`. |

Stable local discovery (`--harness devin`):

- `~/.local/share/devin/cli/transcripts/*.json` (`DEVIN_HOME` or `XDG_DATA_HOME` override the root)

TraceKit does not open `sessions.db` and does not call Devin Cloud. Export the conversation first, or point `--path` at a transcript directory.

Token accounting follows ATIF v2.0 inclusive `input_tokens`. Devin `prompt_tokens` already include cached tokens; legacy `metadata.metrics.input_tokens` exclude cache reads and are expanded before export. Dollar cost is mapped only when the export reports `cost_usd`. Devin plan units such as ACUs are ignored.

Canonical mapping includes `exec` → `shell_command`, `read` → `file_read`, `edit` → `file_write`, and `run_subagent` → `subagent`.

## Privacy

Committed fixtures under `test/fixtures/cursor/` and `test/fixtures/devin/` are synthetic. Do not commit real Cursor or Devin session data. Reports and ATIF exports stay redacted by default.
