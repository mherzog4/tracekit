# TraceKit

TraceKit is an open-source, MIT-licensed debugger for coding-agent trajectories. It discovers local Claude Code, Codex CLI, and pi sessions with zero config, normalizes them to **ATIF v2.0**, clusters deterministic failure modes, and exports redacted ATIF or eval-ready JSONL.

It is built for agent-first use: fast startup, machine-readable JSON/NDJSON, and a Node 22+ / Bun dual-compatible CLI (`npx tracekit`).

## Quickstart

```bash
# from a checkout
bun install
bun test

# ingest whatever local sessions are on this machine
bun src/cli.ts ingest --out .tracekit

# clustered failure report
bun src/cli.ts report --in .tracekit --format json
bun src/cli.ts report --in .tracekit --format md

# redacted exports (redaction is on by default)
bun src/cli.ts export --in .tracekit --format atif --out trajectories.atif.jsonl
bun src/cli.ts export --in .tracekit --format atif --out trajectories.atif.tar.zst
bun src/cli.ts export --in .tracekit --format evals --out evals.jsonl
bun src/cli.ts validate trajectories.atif.jsonl
```

Override discovery with `--path` (repeatable) and `--harness claude-code|codex-cli|pi`. Pass `--no-redact` to export raw text.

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

- **Effect-TS** sits at the CLI, schema, and I/O boundary (`effect`, `@effect/cli`, `@effect/platform`, `@effect/platform-node`, `effect/Schema`).
- **Harness adapters** parse Claude Code, Codex CLI, and pi into a plain TypeScript session model.
- **Failure-mode detectors** are pure functions with no Effect imports, so new detectors do not require Effect knowledge.
- **Local store** defaults to `.tracekit/` (`index.json` + `sessions/*.atif.jsonl`).

### Default discovery

| Harness | Default location |
| --- | --- |
| Claude Code | `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl` plus `<uuid>/subagents/*.jsonl` (`CLAUDE_CONFIG_DIR` overrides the root) |
| Codex CLI | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` and `.jsonl.zst`, plus `~/.codex/archived_sessions/` (`CODEX_HOME` overrides the root) |
| pi | `~/.pi/agent/sessions/--<encoded-cwd>--/<ts>_<uuid>.jsonl` |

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
import { validateAtifJsonl } from "tracekit";
const result = validateAtifJsonl(text, { strict: true });
```

The validator checks the live ATIF v2.0 envelope, the pinned official JSON Schema Draft 2020-12 files (`spec/atif/v2.0`, Harbor commit `19b2ecc0050fa49dcf5921daf2f50cd1877b493c`), record ordering, contiguous `step_id`s, content-part discriminators, canonical overlays, extension namespaces, and inclusive token accounting. Readers dispatch on the line-1 `meta.document_type`, never on the filename alone. Events documents are consolidated before report or export.

## Failure-mode detectors

v1 ships eight deterministic detectors:

| ID | What it flags |
| --- | --- |
| `shell_retry_loop` | The same shell command repeated three or more times |
| `edit_thrash` | The same path edited three or more times |
| `context_rot_post_compaction` | Restated tasks or repeated failed commands after compaction |
| `hallucinated_path_or_tool` | Missing paths or unknown tools |
| `verification_skip` | Completed runs that edited files without a later test/lint/typecheck |
| `token_burn_no_progress` | High token spend with no successful edits or repeated agent text |
| `subagent_orphan` | Spawned subagents with no child trajectory, or children with no parent |
| `human_bailout` | Cancelled runs or explicit user stop/abort messages |

Each finding includes `severity`, trajectory/step references, and an evidence summary.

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
bun run build:node
bun run build:bin
```

CI runs typecheck, `bun test`, the Node CLI bundle, and the compiled binary on Node 22.

## License

MIT © 2026 Matt Herzog
