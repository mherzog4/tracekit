# Case Study #1: Dogfooding audit (2027-01-01)

On 2027-01-01, Matt Herzog ran TraceKit on 123 personal-project coding sessions. The scan covered Claude Code (22 sessions), `pi` (100 sessions), and Codex CLI (1 session). Ingest skipped 0 sessions.

This page publishes only aggregate counts from that run. It includes no session text, no project names, and no local paths.

## Report

The table below is the exact `tracekit report --format table` output from the audit.

```text
TraceKit failure-mode report
sessions=123 findings=257 clusters=75 wasted_tokens=104421166 known_usd=$22.6640 unknown_tokens=71384101

mode                        findings  tokens      known_usd   unknown_tok
token_burn_no_progress      39        49539602    $0.5399     49134662
verification_skip           18        28420026    $9.1967     12093008
hallucinated_path_or_tool   176       16280484    $5.2729     9966578
edit_thrash                 17        9087573     $5.2623     359272
context_rot_post_compaction 5         2118689     $2.9072     0
human_bailout               2         0           $0.0000     0

harness                     findings  tokens      known_usd
claude-code                 116       71384101    $0.0000
pi                          141       33037065    $22.6640

model                       findings  tokens      known_usd
claude-opus-5-5             116       71384101    $0.0000
gpt-5.6-sol                 141       33037065    $22.6640
<synthetic>                 7         0           $0.0000
```

The run found 257 findings in 75 clusters, 104,421,166 wasted tokens, `$22.6640` known USD on `pi`, and `71,384,101` unknown-cost Claude Code tokens. Overlapping findings on the same step count that step once in the overall total, so the per-mode token rows can add up to more than the cross-harness total.

## What stood out

- `verification_skip`: 18 findings, 28.4M tokens, `$9.20` known USD. This was the largest known dollar waste. These are completed sessions that wrote files and never ran a later test, lint, or typecheck.
- `hallucinated_path_or_tool`: 176 findings, 16.3M tokens, `$5.27` known USD. This was the most frequent failure. These are failed tool calls for a missing path or an unknown tool.
- `edit_thrash`: 17 findings, 9.1M tokens, `$5.26` known USD. The same path was edited repeatedly, with a revert, restore, or failing check.
- `context_rot_post_compaction`: 5 findings, 2.1M tokens, `$2.91` known USD. After compaction, the agent lost the thread of the original task.
- `token_burn_no_progress`: 39 findings, 49.5M tokens (`$0.54` known + 49.1M unpriced). These sessions spent heavily without successful edits or verification.

## What dogfooding caught in TraceKit

The same run also found two product issues in TraceKit itself.

1. `claude-opus-5-5` was missing from the 2026-12-01 offline price table. The 71.4M Claude Code tokens therefore stayed transparently in `unknown_tokens` instead of being faked as `$0`. The table still prints `$0.0000` in the known USD column for Claude Code because none of those tokens had a known price. The unknown token count is reported separately so the missing price stays visible.
2. `bun.lock` used `lockfileVersion: 2` on Bun 1.2.22, and `bun install` failed on that runtime.

## Run the same audit

These commands work on any machine that already has local Claude Code, Codex CLI, `pi`, or opencode sessions. Default ingest discovers those sessions with no extra config. Reports and exports are redacted by default.

From a TraceKit checkout:

```bash
bun install
bun src/cli.ts ingest --out .tracekit
bun src/cli.ts report --in .tracekit --format table
bun src/cli.ts export --in .tracekit --format evals --out evals.jsonl
bun src/cli.ts export --in evals.jsonl --check-redaction
```

After `@tracekit/cli` is installed:

```bash
tracekit ingest --out .tracekit
tracekit report --in .tracekit --format table
tracekit export --in .tracekit --format evals --out evals.jsonl
tracekit export --in evals.jsonl --check-redaction
```

`--check-redaction` scans an existing export file and exits non-zero if residual sensitive data remains. Pass the export file to `--in`, not the `.tracekit` store directory. Delete `.tracekit` when you are done, because the local store keeps the original unredacted sessions. Do not commit `.tracekit`, raw session files, or unredacted exports.
