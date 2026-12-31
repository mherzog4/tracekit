# Harbor ATIF v2.0 ecosystem listing

TraceKit should appear on Harbor's ATIF v2.0 ecosystem page once `@tracekit/cli` is publicly installable from npm.

- Ecosystem page: https://atif.harborframework.com/guides/ecosystem
- Source file: [`docs-mintlify/guides/ecosystem.mdx`](https://github.com/harbor-framework/atif/blob/main/docs-mintlify/guides/ecosystem.mdx) in [harbor-framework/atif](https://github.com/harbor-framework/atif)
- Submit condition from TraceKit issue #16: open the Harbor docs PR after the package is publicly installable

`@tracekit/cli` is not on the npm registry yet, and this repository has no GitHub Release. Do not open the Harbor PR until `npx @tracekit/cli --help` works from a clean machine.

## Proposed Harbor docs change

Add a **Debugging, diagnosis, and dataset curation** subsection after **Observability & OpenTelemetry** in `docs-mintlify/guides/ecosystem.mdx`:

```mdx
## Debugging, diagnosis, and dataset curation

- **[TraceKit](https://github.com/mherzog4/tracekit)** (`@tracekit/cli`): Cross-harness debugger for coding-agent trajectories. Discovers local Claude Code, Codex CLI, and pi sessions, normalizes them to ATIF v2.0, validates documents against the official ATIF v2.0 JSON Schema, clusters deterministic failure modes, and exports redacted ATIF or eval JSONL. Failure findings are written as namespaced `extension` records under `io.tracekit.failures`. Install with `npx @tracekit/cli`.
```

Keep the listing factual and limited to ATIF v2.0 behavior already implemented on TraceKit `main`:

- Readers accept `.atif.jsonl`, `.atif-e.jsonl`, and `.atif.tar.zst`
- Writers emit consolidated `trajectories` documents with `schema_version: "ATIF-v2.0"`
- Official schema pin: Harbor ATIF commit `19b2ecc0050fa49dcf5921daf2f50cd1877b493c`
- Canonical action overlays are populated so detectors stay harness-agnostic

Do not list unreleased TraceKit work such as Harbor eval-task directories, SFT/DPO export, or additional harness adapters.

## Draft Harbor pull request

**Title:** List TraceKit in the ATIF v2.0 ecosystem docs

**Body:**

```md
## Summary

Add TraceKit to the ATIF v2.0 ecosystem guide as a debugging, diagnosis, and dataset-curation tool.

TraceKit discovers local Claude Code, Codex CLI, and pi sessions, normalizes them to ATIF v2.0, validates the official JSON Schema, clusters deterministic failure modes, and exports redacted ATIF or eval JSONL.

- Repository: https://github.com/mherzog4/tracekit
- Package: `@tracekit/cli` (`npx @tracekit/cli --help`)
- ATIF: writes `schema_version: "ATIF-v2.0"` trajectories documents and `io.tracekit.failures` extension records

## Test plan

- [ ] `node scripts/sync-mintlify.mjs --check`
- [ ] Mintlify validate / broken-links on `docs-mintlify/`
- [ ] Confirm `npx @tracekit/cli --help` works from npm before merge
```

## Submission checklist

1. Publish `@tracekit/cli` and confirm `npm view @tracekit/cli version`.
2. Fork `harbor-framework/atif`.
3. Edit only `docs-mintlify/guides/ecosystem.mdx`. Do not hand-edit generated Mintlify files.
4. Open the Harbor PR with the draft title and body above.
5. Link the Harbor PR from the TraceKit release notes.
