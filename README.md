# TraceKit: Coding Agent Debugger and Trajectory Dataset Curation

[![CI](https://github.com/mherzog4/tracekit/actions/workflows/ci.yml/badge.svg)](https://github.com/mherzog4/tracekit/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@tracekit/cli.svg)](https://www.npmjs.com/package/@tracekit/cli)
[![ATIF v2.0](https://img.shields.io/badge/ATIF-v2.0-1f6feb.svg)](https://atif.harborframework.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node 22+](https://img.shields.io/badge/Node-22%2B-339933.svg)](package.json)
[![Bun](https://img.shields.io/badge/Bun-1.4%2B-000000.svg)](package.json)

TraceKit is an open-source, MIT-licensed coding agent debugger for **cross-harness diagnosis and dataset curation**. It discovers local **Claude Code**, **Codex CLI**, **pi**, and **opencode** sessions with zero config, imports **Cursor** and **Devin** exports from local files, and normalizes every trajectory to **ATIF v2.0**.

**Diagnose** deterministic failure-mode clusters and the wasted tokens and cost they burn. **Curate** redacted `.atif.jsonl`, Harbor eval tasks, SFT data, and DPO preference pairs from the same store.

Session viewers replay one harness's logs. TraceKit compares failure modes, wasted tokens, and cost across harnesses, then turns those normalized trajectories into shareable eval and training datasets.

It is built for agent-first use: fast startup, machine-readable JSON/NDJSON, and a Node 22+ / Bun dual-compatible CLI (`npx @tracekit/cli`).

![TraceKit clusters failures and wasted costs across six coding agents and exports redacted ATIF v2.0, Harbor eval, SFT, and DPO data](docs/assets/social-preview.png)

[Install](#install) · [Quickstart](#quickstart) · [Demo](#demo) · [Case studies](#case-studies) · [Export](#export-atif-harbor-evals-and-sftdpo-datasets) · [CLI reference](#cli-reference) · [Architecture](#architecture) · [Compare](#how-tracekit-compares-to-session-viewers) · [FAQ](#faq)

## Install

The npm package is `@tracekit/cli` because unscoped `tracekit` on npm is an unrelated stack-trace library. The installed binary is still `tracekit`.

```bash
# npm / npx (Node 22+)
npx @tracekit/cli --help
npm install -g @tracekit/cli
tracekit --help

# Bun
bunx @tracekit/cli --help

# Homebrew (macOS and Linux)
brew tap mherzog4/tracekit https://github.com/mherzog4/tracekit.git
brew install tracekit
```

Standalone binaries for macOS arm64/x64 and Linux arm64/x64 are attached to each [GitHub Release](https://github.com/mherzog4/tracekit/releases), with a `SHA256SUMS` file.

Until the first npm publish, run the CLI from a checkout with `bun src/cli.ts`.

## Quickstart

Copy-paste this from a checkout. It uses the bundled anonymized fixtures, so it does not need local agent sessions.

```bash
bun install
bun src/cli.ts ingest \
  --path test/fixtures/claude-code/sess-cc-1.jsonl \
  --path test/fixtures/codex-cli/rollout-2026-10-30T11-00-00-cx-1.jsonl \
  --path test/fixtures/pi/2026-10-30T12-00-00-000Z_pi-sess-1.jsonl \
  --out .tracekit
bun src/cli.ts report --in .tracekit --format table
bun src/cli.ts ui --in .tracekit --no-open
bun src/cli.ts export --in .tracekit --format atif --out trajectories.atif.jsonl
bun src/cli.ts validate trajectories.atif.jsonl
```

After `@tracekit/cli` is installed:

```bash
npx @tracekit/cli ingest --out .tracekit
npx @tracekit/cli report --in .tracekit --format table
```

## Demo

Captured from the bundled anonymized fixtures with TraceKit 0.1.0. Reports are redacted by default.

<!-- docs-demo:start -->
```text
$ bun src/cli.ts ingest \
    --path test/fixtures/claude-code/sess-cc-1.jsonl \
    --path test/fixtures/codex-cli/rollout-2026-10-30T11-00-00-cx-1.jsonl \
    --path test/fixtures/pi/2026-10-30T12-00-00-000Z_pi-sess-1.jsonl \
    --out .tracekit
{
  "ok": true,
  "command": "ingest",
  "out": ".tracekit",
  "session_count": 3,
  "skipped_count": 0,
  "skipped": [],
  "merge": true
}

$ bun src/cli.ts report --in .tracekit --format table
TraceKit failure-mode report
sessions=3 findings=2 clusters=2 wasted_tokens=1370 known_usd=$0.0042 unknown_tokens=0

mode                        findings  tokens      known_usd   unknown_tok
hallucinated_path_or_tool   1         1200        $0.0009     0
verification_skip           1         170         $0.0033     0

harness                     findings  tokens      known_usd
claude-code                 1         1200        $0.0009
pi                          1         170         $0.0033

model                       findings  tokens      known_usd
claude-sonnet-4-5           2         1370        $0.0042
```
<!-- docs-demo:end -->

The same fixtures produce two findings: a Claude Code `Read` of `demo-app/missing.py` that failed with `ENOENT`, and a completed pi trajectory that edited files without a later test, lint, or typecheck.

## Case studies

[Case Study #1: 123-session dogfooding audit](docs/case-studies/01-dogfood-audit.md). 257 findings, 104,421,166 wasted tokens, `$22.6640` known USD, and 71,384,101 unpriced Claude Code tokens.

```bash
# ingest whatever local sessions are on this machine
bun src/cli.ts ingest --out .tracekit

# clustered failure report (redacted by default)
bun src/cli.ts report --in .tracekit --format json
bun src/cli.ts report --in .tracekit --format table
bun src/cli.ts report --in .tracekit --format ndjson
bun src/cli.ts report --in .tracekit --format md

# optional human-readable cluster names (opt-in; default reports stay local and free)
# TRACEKIT_LLM_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY as required by the provider
bun src/cli.ts report --in .tracekit --name-clusters --llm-provider ollama --llm-model llama3.2
bun src/cli.ts report --in .tracekit --name-clusters --llm-provider openai --llm-model gpt-4o-mini --max-llm-tokens 8000 --max-llm-cost 0.05

# optional localhost dashboard of failure clusters, diffs, and eval export
bun src/cli.ts ui --in .tracekit --no-open

# detector precision/recall benchmark (JSON)
bun run benchmark:detectors

# redacted exports (redaction is on by default)
bun src/cli.ts export --in .tracekit --format atif --out trajectories.atif.jsonl
bun src/cli.ts export --in .tracekit --format atif --out trajectories.atif.tar.zst
bun src/cli.ts export --in .tracekit --format evals --out evals.jsonl
bun src/cli.ts export --in .tracekit --format evals --harbor-out harbor-tasks
bun src/cli.ts export --in .tracekit --format sft --out sft.jsonl
bun src/cli.ts export --in .tracekit --format dpo --min-quality 0.5 --out dpo.jsonl
bun src/cli.ts validate trajectories.atif.jsonl

# verify a shareable export without writing a new file
bun src/cli.ts export --in trajectories.atif.jsonl --check-redaction
```

Override discovery with `--path` (repeatable) and `--harness claude-code|codex-cli|pi|opencode|cursor|devin`. Pass `--no-redact` to print or export raw text.

Cursor and Devin imports are file-based. Point `--path` at an export, or pass `--harness cursor` / `--harness devin` to scan the stable local transcript directories documented in [docs/adapters/cursor-and-devin.md](docs/adapters/cursor-and-devin.md). Neither importer uses cloud APIs.

```bash
bun src/cli.ts ingest --path test/fixtures/cursor/sess-cursor-1.jsonl --harness cursor --out .tracekit
bun src/cli.ts ingest --path test/fixtures/devin/sess-devin-1.json --harness devin --out .tracekit
```

Ingest merges into an existing store by default and reparses only new or changed source files, including Claude subagent transcripts. Use `--replace` to rewrite the index from the current run, `--prune` to drop sessions whose source files disappeared, `--concurrency N` to bound parallel session loads, and `--strict` to fail when any session is skipped. `--verbose` includes per-session diagnostics; the default ingest output is a summary.

Search the local index with `tracekit search <query> --in .tracekit`. Search prints JSON and redacts by default. Existing stores migrate automatically; `tracekit rebuild-index --in .tracekit` rebuilds the SQLite/FTS5 cache from stored ATIF files.

After a coding-agent run, `tracekit hook` analyzes that one session, updates only that session in the store, and prints a redacted JSON summary. Optional integrations cover Claude Code and Codex `Stop` hooks plus herdr and pi post-run hooks. Hooks report by default, fail open, and never send session data over the network. Install and uninstall steps are in [docs/hooks.md](docs/hooks.md).

```bash
bun src/cli.ts hook --path test/fixtures/claude-code/sess-cc-1.jsonl --out .tracekit
bun src/cli.ts hook install --target claude-code
bun src/cli.ts hook uninstall --target claude-code
```

`report` and `export` accept `--detector`, `--severity`, `--harness`, `--model`, `--since`, and `--until`. `export --only-failures` keeps sessions that have at least one matching finding. Parent and child trajectories stay together: a session is kept when any of its trajectories match.

Default `tracekit report` makes no network calls and incurs no LLM cost. Pass `--name-clusters` to add a short `label` and `summary` to each existing cluster. That pass never changes detector findings or cluster membership. Only redacted, size-limited cluster summaries are sent. Transcript text is treated as untrusted data, and model output is validated with `effect/Schema`. Results are cached by redacted summary hash plus provider, model, and endpoint. `--max-llm-tokens` and `--max-llm-cost` cap spend; usage is reported on the named report. Provider failure, timeout, budget exhaustion, or invalid output falls back to deterministic cluster names. Remote `--llm-endpoint` values must use HTTPS; HTTP is allowed only on loopback. `--llm-cache` must point at a TraceKit cache file, not an existing export.

`--llm-provider` is `openai`, `anthropic`, or `ollama`. `--llm-model` and `--llm-endpoint` override the provider defaults (`gpt-4o-mini` / `https://api.openai.com/v1`, `claude-3-5-haiku-latest` / `https://api.anthropic.com`, `llama3.2` / `http://127.0.0.1:11434`). `--model` still filters sessions by the harness model and is unrelated to `--llm-model`. API keys come from `TRACEKIT_LLM_API_KEY`, or from `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`. Local Ollama needs no key. HTTP endpoints are accepted only for loopback hosts so API keys and cluster summaries are not sent in the clear.

## Export ATIF, Harbor evals, and SFT/DPO datasets

TraceKit curates shareable datasets from the same normalized store used for diagnosis. Exports are redacted by default.

| Dataset | Command | Output |
| --- | --- | --- |
| ATIF v2.0 | `tracekit export --in .tracekit --format atif --out trajectories.atif.jsonl` | Redacted consolidated `.atif.jsonl` trajectories |
| Harbor eval tasks | `tracekit export --in .tracekit --format evals --harbor-out harbor-tasks` | Harbor task directories from eval cases |
| SFT | `tracekit export --in .tracekit --format sft --out sft.jsonl` | Supervised fine-tuning examples |
| DPO | `tracekit export --in .tracekit --format dpo --min-quality 0.5 --out dpo.jsonl` | Preference pairs at or above the quality floor |
| Redaction check | `tracekit export --in trajectories.atif.jsonl --check-redaction` | Non-zero exit if residual sensitive data remains |

## CLI reference

| Command | Purpose |
| --- | --- |
| `tracekit ingest` | Discover local sessions, normalize them to ATIF v2.0, and write `.tracekit/` |
| `tracekit report` | Cluster deterministic failure modes and wasted tokens/cost |
| `tracekit ui` | Serve a localhost-only failure-cluster dashboard with edit/retry diffs and redacted eval export |
| `tracekit export` | Write redacted ATIF JSONL, an ATIF archive, eval/SFT/DPO JSONL, or Harbor task directories |
| `tracekit search` | Full-text search the local SQLite/FTS5 index; JSON and redacted by default |
| `tracekit rebuild-index` | Rebuild `.tracekit/index.sqlite` from stored ATIF session files |
| `tracekit hook` | Analyze one completed session, update only that session, and print a redacted JSON summary |
| `tracekit validate` | Validate `.atif.jsonl`, `.atif-e.jsonl`, or `.atif.tar.zst` |

Common flags:

| Flag | Commands | Meaning |
| --- | --- | --- |
| `--path` | `ingest`, `hook` | Explicit session file or directory; repeatable for `ingest` |
| `--harness` | `ingest`, `report`, `export`, `hook` | Limit to `claude-code`, `codex-cli`, `pi`, `opencode`, `cursor`, or `devin` |
| `--out` | `ingest`, `export`, `hook` | Store directory or export path |
| `--in` | `report`, `export`, `search`, `rebuild-index`, `ui` | Store directory or ATIF export |
| `--timeout-ms` / `--feedback` / `--max-retries` | `hook` | Time budget, opt-in continuation, and loop-guard retry cap |
| `--format` | `report`, `export` | Report: `json`, `table`, `ndjson`, `md`. Export: `atif`, `evals`, `sft`, `dpo` |
| `--harbor-out` | `export` | Materialize Harbor task directories from `--format evals` |
| `--min-quality` | `export` | Drop DPO pairs below this `0..1` score; requires `--format dpo` |
| `--detector` / `--severity` / `--model` | `report`, `export` | Filter findings |
| `--since` / `--until` | `report`, `export` | Filter by session time |
| `--only-failures` | `export` | Keep sessions with at least one matching finding |
| `--check-redaction` | `export` | Scan an existing export; non-zero if residual sensitive data remains |
| `--no-redact` | `report`, `export`, `hook`, `ui` | Emit raw text |
| `--name-clusters` | `report` | Opt-in LLM pass that adds `label` and `summary` to existing clusters |
| `--llm-provider` / `--llm-model` / `--llm-endpoint` | `report` | Naming provider (`openai`, `anthropic`, `ollama`), model, and HTTP endpoint; requires `--name-clusters` |
| `--max-llm-tokens` / `--max-llm-cost` | `report` | Token and USD caps for `--name-clusters` (defaults 100000 and $0.25) |
| `--llm-timeout-ms` / `--llm-cache` | `report` | Per-call timeout and local cache path for `--name-clusters` |
| `--port` / `--host` / `--no-open` | `ui` | Bind address (`127.0.0.1` by default), port, and whether to open a browser |
| `--json` | all | Machine-readable errors on stderr |
| `--strict` / `--replace` / `--concurrency` | `ingest` | Fail on skips, rewrite the store, bound parallel loads |

Run `tracekit --help` or `tracekit <command> --help` for the full flag list.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success. `tracekit hook run` also exits 0 on analysis errors so a hook cannot block the agent |
| 2 | Invalid usage or flags |
| 3 | Missing input: nonexistent `--path`, empty discovery, or missing store |
| 4 | Invalid data, including `--strict` ingest skips and failed validation |
| 5 | Partial success: some sessions were skipped and the rest were saved |
| 1 | Unexpected failure |

With `--json`, failures write a structured error object to stderr and leave stdout empty.

## Wasted tokens and cost

Reports include failure counts, wasted tokens, and wasted USD by failure mode, harness, and model, plus a cross-harness total. Costs use harness-reported values when present and otherwise a versioned offline price table (`src/report/prices.ts`, override with `--price-table`). The table stores standard list prices in USD per million tokens, including cache-read and cache-write rates. Lookup prefers the longest matching model id so dated snapshots and family suffixes resolve to the correct row. Output separates `reported_usd`, `estimated_usd`, and unknown cost. Unknown cost is never treated as zero.

Attribution rules:

- A step is wasted when at least one finding references it.
- Overlapping findings on the same step count that step once in the overall total.
- Per failure-mode rows may share a step; the cross-harness total still counts it once.
- Fork-prefix steps copied onto a child trajectory (`originalTrajectoryId`) are counted only on the original trajectory.
- Findings with no step ids attribute the trajectory's non-prefix steps.

The npm CLI bundle is Node 22+ compatible:

```bash
bun run build:node
node dist/cli.js ingest --out .tracekit
```

Standalone native binaries:

```bash
bun run build:bin
./dist/tracekit --help
```

## Architecture

```
native sessions  →  harness adapters  →  normalized trajectories
                                         ↓
                                   ATIF v2.0 .atif.jsonl
                                         ↓
                          pure TS detectors  →  clustered reports
                                         ↓
                          redactor  →  ATIF / eval JSONL export
                                         ↓
                          optional `tracekit ui` (localhost only)
```

- **Effect-TS** sits at the CLI, schema, and I/O boundary (`effect`, `@effect/cli`, `@effect/platform`, `@effect/platform-node`, `effect/Schema`).
- **Harness adapters** parse Claude Code, Codex CLI, pi, opencode, Cursor, and Devin into a plain TypeScript session model.
- **Failure-mode detectors** are pure functions with no Effect imports, so new detectors do not require Effect knowledge.
- **Local store** defaults to `.tracekit/` (`index.json` + `sessions/*.atif.jsonl` + `index.sqlite`). Writes use temporary files and atomic renames. Filtered ingests merge into the existing index. Store corruption is reported instead of scanning leftover session files. The SQLite index is versioned, private, and used for incremental ingest, cached reports/exports, and FTS5 search.
- **`tracekit ui`** is optional and lazy-loaded. It binds to `127.0.0.1`, prints a local URL that includes a one-time access token, serves a self-contained page with no CDNs or third-party scripts, ranks failure clusters by frequency and wasted tokens or cost, shows diffs of failing or thrashing edits, and can export selected clusters as redacted `tracekit.eval.v1` cases. It is not a session viewer. Adapters, reports, and exports work without it.

## Privacy

Ingest stores original, unredacted sessions in `.tracekit/` with private file permissions. Delete that directory when you are done (`rm -rf .tracekit`). Reports, exports, and the `tracekit ui` dashboard are redacted by default; `--check-redaction` scans an existing export and exits non-zero if residual sensitive data remains. Automatic redaction does not guarantee removal of every secret. Default reports stay local. `--name-clusters` sends only redacted, size-limited cluster summaries to the configured model endpoint. See [PRIVACY.md](PRIVACY.md) for the covered secret, PII, and path categories and the placeholder allowlist. Report redaction leaks privately as described in [SECURITY.md](SECURITY.md).

## Ingest scale benchmark

`bun run benchmark:ingest` generates 200 sessions, including several large ones, then runs ingest with both `bun src/cli.ts` and `node dist/cli.js`. The documented memory budget is 512 MiB RSS. Results are written to `benchmarks/ingest/results.json`.

### Default discovery

| Harness | Default location |
| --- | --- |
| Claude Code | `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl` plus `<uuid>/subagents/*.jsonl` (`CLAUDE_CONFIG_DIR` overrides the root) |
| Codex CLI | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` and `.jsonl.zst`, plus `~/.codex/archived_sessions/` (`CODEX_HOME` overrides the root). `.jsonl.zst` uses native `zlib` zstd when available (Node 22.15+) and a bundled decoder on earlier Node 22 and Bun |
| pi | `~/.pi/agent/sessions/--<encoded-cwd>--/<ts>_<uuid>.jsonl`. Session trees v2 and v3 are supported; in-file branches become fork trajectories with stable leaf ids |
| opencode | `~/.local/share/opencode/opencode.db` (or `opencode-<channel>.db`) plus leftover JSON under `storage/`. `XDG_DATA_HOME` relocates the data root; `OPENCODE_DB` overrides the database filename. TraceKit opens SQLite read-only through the Node 22 / Bun `node:sqlite` / `bun:sqlite` adapter. Supported stores: pre-1.2 JSON trees, 1.x `session`/`message`/`part` tables, and 2.x `session_v2`/`session_message` (with optional `session_part`). Child sessions (`parent_id`) become subagent trajectories. |
| Cursor | Explicit `--path` to agent transcript JSONL, composer JSON, or Markdown export. `--harness cursor` scans `~/.cursor/projects/*/agent-transcripts/` (`CURSOR_HOME` overrides the root). See [docs/adapters/cursor-and-devin.md](docs/adapters/cursor-and-devin.md) |
| Devin | Explicit `--path` to `devin --export` ATIF JSON, a transcript JSON file, or chat-message JSONL. `--harness devin` scans `~/.local/share/devin/cli/transcripts/` (`DEVIN_HOME` overrides the root) |

## ATIF v2.0

TraceKit emits consolidated `"trajectories"` documents (`schema_version: "ATIF-v2.0"`). Line 1 is a `meta` record. Body rows are `session`, `trajectory`, `step`, and namespaced `extension` records.

Failure findings are written as extension rows under the reverse-DNS namespace `io.tracekit.failures`. Session metadata uses `io.tracekit.session`. Readers still accept the older `tracekit.failures` and `io.github.mherzog4.tracekit.failures` namespaces; writers emit only the `io.tracekit.*` names.

Canonical action overlays (`shell_command`, `file_write`, `multi`, `mcp`, …) are populated so detectors stay harness-agnostic. Exports replace text and JSON fields larger than 16 KiB with UTF-8 previews and record `original_bytes` in `modified_fields`. `tracekit export --format atif --out trajectories.atif.tar.zst` writes a portable archive whose first entry is `atif.jsonl`, followed by content-addressed blobs.

Validate any ATIF file, including `.atif-e.jsonl` and `.atif.tar.zst`, with the CLI or library:

```bash
bun src/cli.ts validate trajectories.atif.jsonl
bun src/cli.ts validate trajectories.atif.jsonl --json
```

```ts
import { validateAtifJsonl } from "@tracekit/cli";
const result = validateAtifJsonl(text, { strict: true });
```

The validator checks the live ATIF v2.0 envelope, the pinned official JSON Schema Draft 2020-12 files (`spec/atif/v2.0`, Harbor commit `19b2ecc0050fa49dcf5921daf2f50cd1877b493c`), record ordering, contiguous `step_id`s, content-part discriminators, canonical overlays, extension namespaces, and inclusive token accounting. Readers dispatch on the line-1 `meta.document_type`, never on the filename alone. Events documents are consolidated before report or export.

The Harbor ATIF v2.0 ecosystem listing draft lives in [docs/harbor-atif-v2-ecosystem-listing.md](docs/harbor-atif-v2-ecosystem-listing.md). Submit that Harbor docs PR after `@tracekit/cli` is publicly installable.

## Failure-mode detectors

v1 ships eight deterministic detectors. Clusters group findings by detector plus a normalized key (paths, temporary IDs, and numeric arguments), while each finding keeps its original evidence.

| ID | Definition | Thresholds | Severity |
| --- | --- | --- | --- |
| `shell_retry_loop` | The same failed shell command is retried without a successful run or intervening file write. Commands match at ≥80% similarity after whitespace/case normalization. Successful repeats are ignored. | 3 failed similar commands | `medium` at 3–4 repeats, `high` at 5+ |
| `edit_thrash` | The same path is edited repeatedly inside a bounded window **and** there is churn evidence: a revert/restore or a failing test/lint/typecheck. Progressive edits that keep moving forward are not thrash. | 3 edits within 12 steps (and 15 minutes when timestamps exist) | `medium` at 3–4 edits, `high` at 5+ |
| `context_rot_post_compaction` | After compaction, the agent loses the thread: the user restates the original task, a previously failed command fails again, files already read are re-read, or tool success rate drops. Only the next 8 steps are scanned. Short substring overlap is not a restatement. | Jaccard ≥0.55 and length ratio ≥0.5 for restatement; success-rate drop ≥0.30 with ≥3 later tools | restatement / repeat-fail / success drop: `high`; re-reads: `medium` |
| `hallucinated_path_or_tool` | A **failed** tool call reports a missing path (`ENOENT`, `no such file or directory`, `command not found`) or an unknown tool. Successful output that merely contains `not found` is ignored. | one failed matching action | missing path: `medium`; unknown tool: `high` |
| `verification_skip` | A completed parent trajectory wrote files and never ran a later test, lint, or typecheck. Verification is recognized only as an actual runner (`pytest`, `bun test`, `cargo test`, `tsc`, `eslint`, …), not the word `test` inside `cat test/foo.ts`. A check that appears **before** the edit in the same step does not count. | ≥1 edit, completed, no later verification | `medium` |
| `token_burn_no_progress` | High spend with no successful edits or verification. Completed read-only investigations that uniquely read/search ≥2 files are not flagged. Dollar cost is included when present. | 20,000 tokens, or $1.00 with no progress; repeated agent text (≥3) also qualifies at 20,000 tokens | `medium`; `high` at 50,000 tokens or $2.00 |
| `subagent_orphan` | A spawn has no matching child, a child has no parent, or a failed child is ignored by the parent. Matching uses the spawn's `childTrajectoryId`; an unrelated sibling is not treated as a match. | missing child/parent, or failed child with later parent steps that never acknowledge the failure | `high` |
| `human_bailout` | The parent trajectory is cancelled, or the last user message is an explicit abort (`please stop`, `this is going nowhere`, `never mind`). Instructional uses such as `stop the server` are ignored. | cancelled status, or abort-intent last user message | cancelled: `medium`; explicit abort: `high` |

Each finding includes `severity`, trajectory/step references, and an evidence summary.

### Detector benchmark

`benchmarks/detectors/synthetic.jsonl` is a labeled set of positive, negative, boundary, and adversarial cases for all eight detectors across Claude Code, Codex CLI, and pi. `benchmarks/detectors/held-out.jsonl` is a held-out set of anonymized, human-labeled trajectories.

```bash
bun run benchmark:detectors
```

The command prints per-detector precision, recall, F1, and false-positive/false-negative examples as JSON. CI fails if any synthetic detector drops below precision/recall/F1 of 0.90 (`benchmarks/detectors/thresholds.json`). Held-out metrics are reported and not gated.

`bun run check:detectors` walks detector imports transitively and fails on Effect packages, filesystem APIs, or clock/random usage.

## How TraceKit compares to session viewers

| Capability | Session viewers | TraceKit |
| --- | --- | --- |
| Primary job | Replay one harness's logs | Cross-harness diagnosis and dataset curation |
| Failure analysis | Manual inspection of a single session | Deterministic failure-mode clustering |
| Cost | Token totals for one run | Wasted tokens and cost by failure mode, harness, and model |
| Harness coverage | Usually one agent | Claude Code, Codex CLI, pi, opencode, Cursor, and Devin |
| Output | Playback and transcripts | Redacted ATIF v2.0, Harbor evals, SFT data, and DPO pairs |

## FAQ

### Which coding agents does TraceKit support?

Zero-config discovery covers Claude Code, Codex CLI, pi, and opencode. Cursor and Devin import from local files. Pass `--harness claude-code|codex-cli|pi|opencode|cursor|devin` to limit a run.

### Does TraceKit need an LLM to detect failures?

No. Default reports use deterministic detectors and clustering. `--name-clusters` is opt-in and only adds labels and summaries; it never changes findings or cluster membership.

### How do I convert Claude Code, Codex CLI, or other harness sessions to ATIF v2.0?

Run `tracekit ingest --out .tracekit`, then `tracekit export --in .tracekit --format atif --out trajectories.atif.jsonl`. Validate the file with `tracekit validate trajectories.atif.jsonl`.

### How do I export Harbor evals, SFT data, or DPO pairs?

Use `tracekit export --format evals --harbor-out harbor-tasks` for Harbor eval tasks, `--format sft` for SFT data, and `--format dpo --min-quality 0.5` for DPO preference pairs.

### Does session data leave my machine?

Default ingest, report, and export stay local. Reports and exports are redacted by default, and `--check-redaction` scans an existing export. `--name-clusters` sends only redacted, size-limited cluster summaries.

### Which runtimes are supported?

Node 22+ for the published CLI. Contributors who install from a checkout need Bun 1.4 or newer because `bun.lock` uses `lockfileVersion` 2. CI uses Bun 1.5.0. Install the published CLI with `npx @tracekit/cli` or `bunx @tracekit/cli`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, a step-by-step guide to adding a pure TypeScript detector without learning Effect, a shorter harness-adapter guide, and the fixture anonymization rules. Do not commit real session data.

## Development

Use Bun 1.4 or newer. The committed `bun.lock` is `lockfileVersion` 2, which Bun 1.2 and 1.3 cannot read (`Unknown lockfile version`). CI pins Bun 1.5.0. If `bun install` fails on an older Bun, upgrade Bun or run `bunx bun@1.5.0 install`. Do not delete `bun.lock` and regenerate it with Bun 1.2, because that rewrites the lockfile to the older format.

```bash
bun install
bun test
bun run typecheck
bun run check:detectors
bun run check:docs
bun run benchmark:detectors
bun run build:node
bun run build:lib
bun run build:bin
bun run smoke:pack
bun run smoke:bin
```

CI runs typecheck, `bun test`, the official ATIF JSON Schema check, detector purity, docs drift, the detector benchmark, npm tarball smoke tests on Node and Bun, and the compiled binary on Ubuntu and macOS with Node 22 and current Node LTS.

Tag `vX.Y.Z` to publish `@tracekit/cli` with npm provenance and attach checksummed native binaries. The release workflow then opens a pull request that updates `Formula/tracekit.rb` on `main`. Use the Release workflow's `workflow_dispatch` dry run before the first real publish. Live publishes must run from the matching version tag. Publishing requires the `NPM_TOKEN` repository secret.

## License

MIT © 2026 Matt Herzog
