# TraceKit

TraceKit is an open-source, MIT-licensed debugger for coding-agent trajectories. It discovers local Claude Code, Codex CLI, and pi sessions with zero config, normalizes them to **ATIF v2.0**, clusters deterministic failure modes, and exports redacted ATIF or eval-ready JSONL.

It is built for agent-first use: fast startup, machine-readable JSON/NDJSON, and a Node 22+ / Bun dual-compatible CLI (`npx @tracekit/cli`). The npm package is `@tracekit/cli` because unscoped `tracekit` on npm is an unrelated stack-trace library. The installed binary is still `tracekit`.

## Install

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

## Quickstart

```bash
# from a checkout
bun install
bun test

# ingest whatever local sessions are on this machine
bun src/cli.ts ingest --out .tracekit

# clustered failure report (redacted by default)
bun src/cli.ts report --in .tracekit --format json
bun src/cli.ts report --in .tracekit --format table
bun src/cli.ts report --in .tracekit --format ndjson
bun src/cli.ts report --in .tracekit --format md

# detector precision/recall benchmark (JSON)
bun run benchmark:detectors

# redacted exports (redaction is on by default)
bun src/cli.ts export --in .tracekit --format atif --out trajectories.atif.jsonl
bun src/cli.ts export --in .tracekit --format atif --out trajectories.atif.tar.zst
bun src/cli.ts export --in .tracekit --format evals --out evals.jsonl
bun src/cli.ts validate trajectories.atif.jsonl

# verify a shareable export without writing a new file
bun src/cli.ts export --in trajectories.atif.jsonl --check-redaction
```

Override discovery with `--path` (repeatable) and `--harness claude-code|codex-cli|pi`. Pass `--no-redact` to print or export raw text.

Ingest merges into an existing store by default and reparses only new or changed source files, including Claude subagent transcripts. Use `--replace` to rewrite the index from the current run, `--prune` to drop sessions whose source files disappeared, `--concurrency N` to bound parallel session loads, and `--strict` to fail when any session is skipped. `--verbose` includes per-session diagnostics; the default ingest output is a summary.

Search the local index with `tracekit search <query> --in .tracekit`. Search prints JSON and redacts by default. Existing stores migrate automatically; `tracekit rebuild-index --in .tracekit` rebuilds the SQLite/FTS5 cache from stored ATIF files.

`report` and `export` accept `--detector`, `--severity`, `--harness`, `--model`, `--since`, and `--until`. `export --only-failures` keeps sessions that have at least one matching finding. Parent and child trajectories stay together: a session is kept when any of its trajectories match.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 2 | Invalid usage or flags |
| 3 | Missing input: nonexistent `--path`, empty discovery, or missing store |
| 4 | Invalid data, including `--strict` ingest skips and failed validation |
| 5 | Partial success: some sessions were skipped and the rest were saved |
| 1 | Unexpected failure |

With `--json`, failures write a structured error object to stderr and leave stdout empty.

## Wasted tokens and cost

Reports include failure counts, wasted tokens, and wasted USD by failure mode, harness, and model, plus a cross-harness total. Costs use harness-reported values when present and otherwise a versioned offline price table (`src/report/prices.ts`, override with `--price-table`). Output separates `reported_usd`, `estimated_usd`, and unknown cost. Unknown cost is never treated as zero.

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
```

## Privacy

Ingest stores original, unredacted sessions in `.tracekit/` with private file permissions. Delete that directory when you are done (`rm -rf .tracekit`). Reports and exports are redacted by default; `--check-redaction` scans an existing export and exits non-zero if residual sensitive data remains. Automatic redaction does not guarantee removal of every secret. See [PRIVACY.md](PRIVACY.md) for the covered secret, PII, and path categories and the placeholder allowlist.

- **Effect-TS** sits at the CLI, schema, and I/O boundary (`effect`, `@effect/cli`, `@effect/platform`, `@effect/platform-node`, `effect/Schema`).
- **Harness adapters** parse Claude Code, Codex CLI, and pi into a plain TypeScript session model.
- **Failure-mode detectors** are pure functions with no Effect imports, so new detectors do not require Effect knowledge.
- **Local store** defaults to `.tracekit/` (`index.json` + `sessions/*.atif.jsonl` + `index.sqlite`). Writes use temporary files and atomic renames. Filtered ingests merge into the existing index. Store corruption is reported instead of scanning leftover session files. The SQLite index is versioned, private, and used for incremental ingest, cached reports/exports, and FTS5 search.

## Ingest scale benchmark

`bun run benchmark:ingest` generates 200 sessions, including several large ones, then runs ingest with both `bun src/cli.ts` and `node dist/cli.js`. The documented memory budget is 512 MiB RSS. Results are written to `benchmarks/ingest/results.json`.

### Default discovery

| Harness | Default location |
| --- | --- |
| Claude Code | `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl` plus `<uuid>/subagents/*.jsonl` (`CLAUDE_CONFIG_DIR` overrides the root) |
| Codex CLI | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` and `.jsonl.zst`, plus `~/.codex/archived_sessions/` (`CODEX_HOME` overrides the root). `.jsonl.zst` uses native `zlib` zstd when available (Node 22.15+) and a bundled decoder on earlier Node 22 and Bun |
| pi | `~/.pi/agent/sessions/--<encoded-cwd>--/<ts>_<uuid>.jsonl`. Session trees v2 and v3 are supported; in-file branches become fork trajectories with stable leaf ids |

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

## Add a pure TypeScript detector

1. Create `src/detectors/my_detector.ts`.
2. Export `detectMyDetector(session: NormalizedSession): Finding[]`.
3. Do **not** import `effect` or any Effect package.
4. Register the detector in `src/detectors/index.ts`.
5. Add a unit test under `test/`.

```ts
import { findingId } from "../model/helpers.ts";
import type { Finding, NormalizedSession } from "../model/types.ts";

export function detectMyDetector(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    // inspect trajectory.steps / actions and push Finding objects
  }
  return findings;
}
```

Keep detectors deterministic: same input, same findings, no I/O, no clocks.

## Development

```bash
bun install
bun test
bun run typecheck
bun run check:detectors
bun run benchmark:detectors
bun run build:node
bun run build:lib
bun run build:bin
bun run smoke:pack
bun run smoke:bin
```

CI runs typecheck, `bun test`, the official ATIF JSON Schema check, detector purity, the detector benchmark, npm tarball smoke tests on Node and Bun, and the compiled binary on Ubuntu and macOS with Node 22 and current Node LTS.

Tag `vX.Y.Z` to publish `@tracekit/cli` with npm provenance and attach checksummed native binaries. The release workflow then opens a pull request that updates `Formula/tracekit.rb` on `main`. Use the Release workflow's `workflow_dispatch` dry run before the first real publish. Live publishes must run from the matching version tag. Publishing requires the `NPM_TOKEN` repository secret.

## License

MIT © 2026 Matt Herzog
