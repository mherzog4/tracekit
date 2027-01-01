# Current page: homepage

- **URL:** https://www.mattherzog.xyz/tracekit
- **Captured:** 2027-01-01
- **Title tag:** TraceKit — Matt Herzog
- **Meta description:** I built TraceKit to diagnose coding-agent failures across Claude Code, Codex, pi, opencode, Cursor, and Devin, measure wasted cost, and export redacted ATIF v2.0, Harbor evals, SFT, and DPO datasets.

## Nav

Home, Projects, Notes

## 1. Hero

Matt Herzog

TraceKit

I built TraceKit to diagnose coding-agent failures across Claude Code, Codex, pi, opencode, Cursor, and Devin. It measures wasted cost and exports redacted ATIF v2.0, Harbor evals, SFT, and DPO datasets.

TraceKit is cross-harness diagnosis and dataset curation. Session viewers replay one harness's logs. TraceKit compares failure modes, wasted tokens, and USD across harnesses, then turns normalized ATIF v2.0 trajectories into shareable eval and RL datasets.

- **CTA:** "Matt Herzog" → /
- **CTA:** "ATIF v2.0" → https://atif.harborframework.com/spec/v2.0

## 2. Run TraceKit

Run TraceKit

The npm package is `@tracekit/cli` and the binary is `tracekit`. Node.js 22+ and Bun 1.1+ are both supported. Until the first npm publish, run the CLI from a checkout.

Checkout

```
git clone https://github.com/mherzog4/tracekit.git
cd tracekit
bun install
bun src/cli.ts --help
```

Copy

Standalone native binaries are built with `bun build --compile`.

GitHub

- **CTA:** "Copy" → (no href)
- **CTA:** "GitHub" → https://github.com/mherzog4/tracekit

## 3. Fixture demo

Fixture demo

These numbers come from the bundled anonymized fixtures in TraceKit 0.1.0. The report flags `hallucinated_path_or_tool` at 1,200 tokens and `verification_skip` at 170 tokens, for 1,370 wasted tokens and $0.0042.

```
$ bun src/cli.ts ingest \
    --path test/fixtures/claude-code/sess-cc-1.jsonl \
    --path test/fixtures/codex-cli/rollout-2026-10-30T11-00-00-cx-1.jsonl \
    --path test/fixtures/pi/2026-10-30T12-00-00-000Z_pi-sess-1.jsonl \
    --out .tracekit

$ bun src/cli.ts report --in .tracekit --format table
TraceKit failure-mode report
sessions=3 findings=2 clusters=2 wasted_tokens=1370 known_usd=$0.0042 unknown_tokens=0

mode                        findings  tokens      known_usd   unknown_tok
hallucinated_path_or_tool   1         1200        $0.0009     0
verification_skip           1         170         $0.0033     0
```

## 4. Supported harnesses

Supported harnesses

Six harnesses. Claude Code, Codex CLI, pi, and opencode are discovered locally with zero config. Cursor and Devin are imported from local export files.

### Claude Code

Claude Code. Zero-config local discovery.

### Codex CLI

Codex CLI. Zero-config local discovery.

### pi

pi. Zero-config local discovery, including tree forks mapped to ATIF sibling trajectories.

### opencode

opencode. Zero-config local discovery.

### Cursor

Cursor. File-based import of local exports.

### Devin

Devin. File-based import of local exports.

## 5. Failure-mode detectors

Failure-mode detectors

Eight deterministic detectors. They are pure TypeScript rules with no Effect imports.

### shell_retry_loop

`shell_retry_loop` — The same failed shell command is retried without a successful run or intervening file write.

### edit_thrash

`edit_thrash` — The same path is edited repeatedly with revert, restore, or failing check evidence.

### context_rot_post_compaction

`context_rot_post_compaction` — After compaction, the agent restates the task, repeats a failed command, re-reads files, or loses tool success.

### hallucinated_path_or_tool

`hallucinated_path_or_tool` — A failed tool call reports a missing path or an unknown tool.

### verification_skip

`verification_skip` — A completed trajectory wrote files and never ran a later test, lint, or typecheck.

### token_burn_no_progress

`token_burn_no_progress` — High token or dollar spend with no successful edits or verification.

### subagent_orphan

`subagent_orphan` — A spawn has no matching child, a child has no parent, or a failed child is ignored.

### human_bailout

`human_bailout` — The parent trajectory is cancelled, or the last user message is an explicit abort.

## 6. Core commands

Core commands

### tracekit ingest

`tracekit ingest` — Discover local sessions, normalize them to ATIF v2.0, and write .tracekit/.

### tracekit report

`tracekit report` — Cluster failure modes and wasted tokens or cost. Markdown and JSON output, plus opt-in --name-clusters.

### tracekit export

`tracekit export` — Write redacted ATIF, evals, SFT, or DPO with --format atif|evals|sft|dpo, --harbor-out, and --check-redaction.

### tracekit validate

`tracekit validate` — Validate ATIF JSONL, event JSONL, or a portable ATIF archive.

### tracekit search

`tracekit search` — Full-text search the local SQLite and FTS5 index. JSON and redacted by default.

### tracekit atlas

`tracekit atlas` — Build a local redacted dataset from sessions. Requires --consent personal|permitted.

### tracekit hook

`tracekit hook` — Post-run hooks for Claude Code, Codex, pi, and herdr. Reports by default and stays local.

### tracekit ui

`tracekit ui` — Optional localhost failure-cluster dashboard. Not a session viewer.

## 7. Architecture

Architecture

The CLI, streaming ingest, and ATIF v2.0 validation boundary use TypeScript and Effect-TS: `effect`, `@effect/cli`, `@effect/platform`, and `effect/Schema`. Detectors stay in pure TypeScript. The local store keeps a SQLite index with FTS5 search. Exports redact secrets and paths by default.

## Footer

mherzog4/tracekit, MIT License, ATIF v2.0
