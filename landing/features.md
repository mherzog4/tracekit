# Features: TraceKit

Based on: `src/cli/commands.ts`, `src/cli/hook-commands.ts`, `src/adapters/` (`registry.ts`, `discover.ts`, `claude-code.ts`, `codex-cli.ts`, `pi.ts`, `opencode.ts`, `cursor.ts`, `devin.ts`), `src/detectors/` (`index.ts`, `pure.ts`, and the 8 detector modules), `src/cluster/cluster.ts`, `src/export/` (`evals.ts`, `sft.ts`, `dpo.ts`, `harbor.ts`), `src/redact/redact.ts` (the requested `src/redactor/` path is not in this repo), `src/store/index-db.ts` and `src/store/search-docs.ts` (the requested `src/search/` path is not in this repo), `src/hooks/` (`types.ts`, `run.ts`, `install.ts`, `templates.ts`), `src/ui/` (`server.ts`, `dashboard.ts`, `export.ts`, `page.ts`), `src/report/waste.ts`, `src/report/prices.ts`, `src/llm/name-clusters.ts`, `src/llm/providers.ts`, `src/llm/types.ts`, `src/atif/constants.ts`, `src/atif/validator.ts`, `src/ingest/pipeline.ts`, `src/atlas/pipeline.ts`, `scripts/atlas.ts`, `README.md`, `PRIVACY.md`, `package.json`, `docs/hooks.md`, `docs/adapters/cursor-and-devin.md`, `benchmarks/atlas/README.md`, `benchmarks/ingest/README.md`

| Feature | What it does | Plan | Status | Source |
|---|---|---|---|---|
| Automatic session discovery | Finds local Claude Code, Codex CLI, pi, and opencode sessions with no extra setup, then saves them in a local `.tracekit/` folder. Cursor and Devin stay off this default scan. | Free (MIT) | live | `src/adapters/registry.ts` |
| Cross-harness session import | Reads 6 coding-agent formats (Claude Code, Codex CLI, pi, opencode, Cursor, and Devin) and rewrites each session into one shared ATIF v2.0 log. | Free (MIT) | live | `src/adapters/registry.ts` |
| Incremental ingest | Reloads only new or changed session files, merges into an existing store by default, and loads 4 sessions at a time unless you change `--concurrency`. | Free (MIT) | live | `src/cli/commands.ts` |
| Failure-mode clustering | Runs 8 built-in rules that do not call a model, then groups matching findings by rule plus a cleaned-up key (paths, temporary IDs, and numbers). | Free (MIT) | live | `src/detectors/index.ts` |
| Repeated failed command detection | Flags the same failed shell command when it is retried at least 3 times with no successful run or file write in between. Commands count as the same at 80% similarity after case and spacing cleanup. | Free (MIT) | live | `src/detectors/shell_retry_loop.ts` |
| Repeated file-edit detection | Flags a file edited at least 3 times inside 12 steps (and 15 minutes when timestamps exist) when there is also a revert or a later failing test, lint, or typecheck. | Free (MIT) | live | `src/detectors/edit_thrash.ts` |
| Lost-context after compaction detection | After a session is compacted, scans the next 8 steps for a restated task, a repeated failed command, re-read files, or a tool success-rate drop of at least 0.30. | Free (MIT) | live | `src/detectors/context_rot_post_compaction.ts` |
| Missing path or unknown tool detection | Flags a failed tool call that reports a missing path (`ENOENT`, `no such file or directory`, `command not found`) or an unknown tool. Successful output that merely contains `not found` is ignored. | Free (MIT) | live | `src/detectors/hallucinated_path_or_tool.ts` |
| Skipped verification detection | Flags a finished parent session that wrote files and never ran a later test, lint, or typecheck such as `pytest`, `bun test`, `cargo test`, `tsc`, or `eslint`. | Free (MIT) | live | `src/detectors/verification_skip.ts` |
| High spend with no progress detection | Flags 20,000 tokens or $1.00 of spend with no successful edits or verification. Severity becomes high at 50,000 tokens or $2.00. | Free (MIT) | live | `src/detectors/token_burn_no_progress.ts` |
| Orphaned subagent detection | Flags a spawned helper with no matching child, a child with no parent, or a failed child the parent never acknowledges. | Free (MIT) | live | `src/detectors/subagent_orphan.ts` |
| Human stop detection | Flags a cancelled parent session, or a last user message that is an explicit abort such as `please stop`, `this is going nowhere`, or `never mind`. | Free (MIT) | live | `src/detectors/human_bailout.ts` |
| Wasted token and cost tracking | Totals wasted tokens and dollars by failure mode, coding agent, and model. Uses reported cost when present, otherwise a built-in price table dated 2026-12-01. Unknown cost is listed separately and is never treated as $0. | Free (MIT) | live | `src/report/waste.ts` |
| Failure report | Prints clustered findings as JSON, a table, NDJSON, or Markdown, and can filter by coding agent, detector, severity, model, and date range. Default reports stay on the machine and make no network calls. | Free (MIT) | live | `src/cli/commands.ts` |
| Redacted dataset export | Writes redacted ATIF JSONL, a `.atif.tar.zst` archive, eval cases, SFT examples, or DPO pairs. Text fields larger than 16 KiB are replaced with UTF-8 previews. | Free (MIT) | live | `src/cli/commands.ts` |
| Harbor eval task export | Turns eval cases into Harbor task folders when you pass `--format evals --harbor-out`. | Free (MIT) | live | `src/export/harbor.ts` |
| DPO quality floor | Drops DPO preference pairs below a `--min-quality` score from 0 to 1. The default floor is 0. | Free (MIT) | live | `src/export/dpo.ts` |
| Export redaction check | Scans an existing export and exits non-zero if leftover sensitive data is still present. The check prints rule, line, and field path only, never the matched value. | Free (MIT) | live | `src/cli/commands.ts` |
| Local session search | Full-text searches the local index for messages, commands, paths, or evidence. Default output is JSON, redacted, and capped at 50 hits unless you raise `--limit`. | Free (MIT) | live | `src/store/index-db.ts` |
| Search index rebuild | Rebuilds `.tracekit/index.sqlite` from the stored ATIF session files when the local cache is missing or out of date. | Free (MIT) | live | `src/cli/commands.ts` |
| Post-run agent hooks | After one coding-agent run, analyzes that session, updates only that session in the store, and prints a redacted JSON summary. Default time budget is 10,000 ms. `tracekit hook` always exits 0 so a hook cannot block the agent. | Free (MIT) | live | `src/cli/hook-commands.ts` |
| Hook install | Installs optional post-run hooks for Claude Code, Codex, pi, and herdr, at user or project scope. Feedback that asks the agent to continue is off unless you pass `--feedback`. Default retry cap is 1. | Free (MIT) | live | `src/hooks/install.ts` |
| Local failure-cluster dashboard | Serves a localhost page on `127.0.0.1` port 8787 by default. The URL includes a one-time access token. The page ranks failure clusters, shows diffs of failing or repeated edits, and can export selected clusters as redacted eval cases. | Free (MIT) | live | `src/ui/server.ts` |
| Optional AI cluster naming | With `--name-clusters`, adds a short label (max 80 characters) and summary (max 400 characters) to each existing cluster. Default caps are 100,000 tokens and $0.25. Findings and cluster membership stay unchanged. If the model call fails, TraceKit falls back to deterministic names. | Free (MIT) | live | `src/llm/name-clusters.ts` |
| Cross-harness failure benchmark report | Builds a local atlas of wasted tokens and cost by coding agent: JSON and CSV metrics, SVG charts, a Markdown report, and a Hugging Face-ready folder that is not uploaded. Requires `--consent personal` or `--consent permitted`. | Free (MIT) | live | `scripts/atlas.ts` |
| Format validation | Checks `.atif.jsonl`, `.atif-e.jsonl`, and `.atif.tar.zst` files against ATIF v2.0, including record order, step IDs, and the pinned official JSON Schema. Archives default to a 256 MiB decompressed size cap. | Free (MIT) | live | `src/atif/validator.ts` |
| Dual runtime support | Runs on Node 22+ and Bun 1.1+. Until the first npm publish, run the CLI from a checkout with `bun src/cli.ts`. | Free (MIT) | live | `package.json` |

## Integrations

- Claude Code: Finds sessions under `~/.claude/projects/` (or `CLAUDE_CONFIG_DIR`), including subagent transcripts, and can install a Stop hook that analyzes the finished session (`src/adapters/discover.ts`, `src/hooks/templates.ts`)
- Codex CLI: Finds `rollout-*.jsonl` and `.jsonl.zst` sessions under `~/.codex/sessions/` and `~/.codex/archived_sessions/` (or `CODEX_HOME`), and can install a Stop hook (`src/adapters/discover.ts`, `src/hooks/templates.ts`)
- pi: Finds sessions under `~/.pi/agent/sessions/`, supports session trees v2 and v3, and can install a post-run extension (`src/adapters/pi.ts`, `src/hooks/templates.ts`)
- opencode: Finds local `opencode.db` (or `opencode-<channel>.db`) stores and leftover JSON sessions, opened read-only (`src/adapters/opencode.ts`)
- Cursor: Imports agent transcript JSONL, composer JSON, or Markdown chat exports from a file path, or scans `~/.cursor/projects/*/agent-transcripts/` when you pass `--harness cursor` (`src/adapters/cursor.ts`, `docs/adapters/cursor-and-devin.md`)
- Devin: Imports `devin --export` ATIF JSON, local transcript JSON, or chat-message JSONL, or scans `~/.local/share/devin/cli/transcripts/` when you pass `--harness devin` (`src/adapters/devin.ts`, `docs/adapters/cursor-and-devin.md`)
- herdr: Installs a post-run plugin (herdr 0.7.0+) that analyzes a finished pane session and always exits 0 so it cannot block the pane (`src/hooks/templates.ts`)
- Harbor / ATIF v2.0: Writes and validates ATIF v2.0 trajectory files, and can materialize Harbor eval task folders from those sessions (`src/atif/constants.ts`, `src/export/harbor.ts`)

## Limits

- TraceKit is pre-`v0.1.0` and is not published to npm yet. Until that first publish, run the CLI from a checkout with `bun src/cli.ts` (`README.md`, `package.json`)
- TraceKit is not a general session replay viewer. The dashboard ranks failure clusters and shows edit diffs; it does not play back a full session (`src/ui/server.ts`, `README.md`)
- The local `.tracekit/` store keeps original, unredacted sessions. Reports, exports, search, hooks, and the dashboard redact by default. Pass `--no-redact` only when you need the raw text (`PRIVACY.md`)
- Automatic redaction cannot guarantee 100% secret removal. Novel token formats, secrets split across fields, screenshots, binary payloads, and values that miss a documented rule can remain (`PRIVACY.md`)
- Cursor IDE `state.vscdb` databases are not opened. Export the chat to JSON or Markdown, or point `--path` at agent transcripts (`docs/adapters/cursor-and-devin.md`)
- Devin `sessions.db` is not opened, and TraceKit does not call Devin Cloud. Export the conversation first, or point `--path` at a transcript directory (`docs/adapters/cursor-and-devin.md`)
- `--name-clusters` is the only feature that sends data off the machine. It sends redacted, size-limited cluster summaries to the model endpoint you configure. Full transcripts are not uploaded (`PRIVACY.md`, `src/cli/commands.ts`)
- Default `tracekit ingest` discovers Claude Code, Codex CLI, pi, and opencode only. Cursor and Devin need `--path` or `--harness cursor` / `--harness devin` (`src/adapters/registry.ts`)
- `tracekit ui` binds to localhost only (`127.0.0.1`, `localhost`, or `::1`) and refuses other hosts (`src/ui/server.ts`)
- `tracekit hook` always exits 0, even on analysis errors, timeouts, or bad input, so a hook cannot block the agent (`src/cli/hook-commands.ts`, `docs/hooks.md`)
- `tracekit atlas --publish` is rejected. The command writes a local dataset only. Publishing a Hugging Face dataset needs a separate explicit opt-in after local generation and a manual redaction review (`scripts/atlas.ts`, `src/atlas/pipeline.ts`)
- Remote `--llm-endpoint` values must use HTTPS. HTTP is allowed only on loopback hosts (`src/llm/providers.ts`)
- Node 22+ or Bun 1.1+ is required (`package.json`)
- The ingest scale benchmark documents a 512 MiB memory budget for 200 generated sessions (`benchmarks/ingest/README.md`)
