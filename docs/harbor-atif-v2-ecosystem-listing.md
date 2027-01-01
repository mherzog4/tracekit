# Harbor ATIF v2.0 ecosystem listing

TraceKit should appear on Harbor's ATIF v2.0 ecosystem page once `@tracekit/cli` is publicly installable from npm.

- Ecosystem page: https://atif.harborframework.com/guides/ecosystem
- Source file: [`docs-mintlify/guides/ecosystem.mdx`](https://github.com/harbor-framework/atif/blob/main/docs-mintlify/guides/ecosystem.mdx) in [harbor-framework/atif](https://github.com/harbor-framework/atif)
- Target section: **Evaluation, SFT, & Reinforcement Learning Pipelines**
- Submit condition from TraceKit issue #16: open the Harbor docs PR after the package is publicly installable

`@tracekit/cli` is not on the npm registry yet, and this repository has no GitHub Release. Do not open the Harbor PR until `npx @tracekit/cli --help` works from a clean machine.

## Proposed Harbor docs change

Add a TraceKit bullet under **Evaluation, SFT, & Reinforcement Learning Pipelines** in `docs-mintlify/guides/ecosystem.mdx`:

```mdx
- **[TraceKit](https://github.com/mherzog4/tracekit)** (`@tracekit/cli`): Cross-harness coding-agent debugger and dataset curator. Discovers local Claude Code, Codex CLI, pi, and opencode sessions with zero config, imports Cursor and Devin exports from local files, normalizes trajectories to ATIF v2.0 `.atif.jsonl`, clusters deterministic failure modes, measures wasted tokens and cost, and exports redacted ATIF, Harbor eval tasks, SFT data, and DPO preference pairs. Failure findings are written as namespaced `extension` records under `io.tracekit.failures`. Install with `npx @tracekit/cli`.
```

Keep the listing factual and limited to ATIF v2.0 behavior already implemented on TraceKit `main`:

- Readers accept `.atif.jsonl`, `.atif-e.jsonl`, and `.atif.tar.zst`
- Writers emit consolidated `trajectories` documents with `schema_version: "ATIF-v2.0"`
- Official schema pin: Harbor ATIF commit `19b2ecc0050fa49dcf5921daf2f50cd1877b493c`
- Canonical action overlays are populated so detectors stay harness-agnostic
- Zero-config discovery covers Claude Code, Codex CLI, pi, and opencode; Cursor and Devin import from local files
- `tracekit export --format evals --harbor-out harbor-tasks` materializes Harbor eval task directories
- `tracekit export --format sft` and `tracekit export --format dpo --min-quality 0.5` write SFT examples and DPO preference pairs

## Draft Harbor pull request

**Title:** List TraceKit in the ATIF v2.0 ecosystem docs

**Body:**

```md
## Summary

Add TraceKit to the ATIF v2.0 ecosystem guide under Evaluation, SFT, & Reinforcement Learning Pipelines.

TraceKit discovers local Claude Code, Codex CLI, pi, and opencode sessions, imports Cursor and Devin exports from local files, normalizes them to ATIF v2.0 `.atif.jsonl`, validates the official JSON Schema, clusters deterministic failure modes, measures wasted tokens and cost, and exports redacted ATIF, Harbor eval tasks, SFT data, and DPO preference pairs.

- Repository: https://github.com/mherzog4/tracekit
- Package: `@tracekit/cli` (`npx @tracekit/cli --help`)
- ATIF: writes `schema_version: "ATIF-v2.0"` trajectories documents and `io.tracekit.failures` extension records
- Datasets: Harbor eval tasks (`--format evals --harbor-out harbor-tasks`), SFT (`--format sft`), and DPO (`--format dpo --min-quality 0.5`)

## Test plan

- [ ] `node scripts/sync-mintlify.mjs --check`
- [ ] Mintlify validate / broken-links on `docs-mintlify/`
- [ ] Confirm `npx @tracekit/cli --help` works from npm before merge
```

## Submission checklist

1. Publish `@tracekit/cli` and confirm `npm view @tracekit/cli version`.
2. Fork `harbor-framework/atif`.
3. Edit only `docs-mintlify/guides/ecosystem.mdx`. Do not hand-edit generated Mintlify files.
4. Add the TraceKit listing under **Evaluation, SFT, & Reinforcement Learning Pipelines**.
5. Open the Harbor PR with the draft title and body above.
6. Link the Harbor PR from the TraceKit release notes.
