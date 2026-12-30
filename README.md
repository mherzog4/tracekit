# TraceKit

Cross-harness coding-agent trajectory debugger, deterministic failure-mode clusterer, and ATIF v2.0 eval/RL exporter.

TraceKit is built for agent-first ergonomics: fast startup, machine-readable JSON/NDJSON, strict ATIF v2.0 output, and zero-config discovery of local Claude Code, Codex CLI, and pi sessions.

## Quickstart

```bash
# From a clone
bun install
bun test
bun run src/cli.ts ingest
bun run src/cli.ts report --format json
bun run src/cli.ts export --format atif --out ./trajectories.atif.jsonl

# Node 22+ (after build)
bun run build:node
node dist/cli.js ingest --harness all
npx tracekit report --format md
```

Default discovery roots:

| Harness | Default path |
| --- | --- |
| Claude Code | `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl` and `<uuid>/subagents/*.jsonl` |
| Codex CLI | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (+ `.jsonl.zst`, `~/.codex/archived_sessions/`) |
| pi | `~/.pi/agent/sessions/--<encoded-cwd>--/<ts>_<uuid>.jsonl` |

Override discovery with `--path` and `--harness claude-code|codex|pi`. Ingest writes a local store at `.tracekit/` (`index.json` + `sessions/*.atif.jsonl`).

### Commands

```bash
tracekit ingest [--harness all|claude-code|codex|pi] [--path PATH] [--out DIR]
tracekit report [--format json|md] [--store DIR] [--path FILE.atif.jsonl]
tracekit export --format atif|evals [--store DIR] [--out FILE] [--no-redact]
tracekit validate --path FILE.atif.jsonl
```

`report` defaults to JSON. Export redacts API keys, tokens, private keys, env secrets, and home/username paths unless `--no-redact` is set.

## Architecture

```
native sessions  →  harness adapters  →  ATIF v2.0 .atif.jsonl
                                         ↓
                              pure TS failure detectors
                                         ↓
                         clustered report / eval JSONL
```

- **Effect-TS** sits at the CLI (`@effect/cli`), schema (`effect/Schema`), streaming ingest pipeline (`effect/Stream`), and Node runtime (`@effect/platform-node`) boundary.
- **Adapters** translate Claude Code, Codex CLI, and pi logs into consolidated ATIF v2.0 trajectories documents.
- **Detectors** are pure TypeScript functions with no Effect imports. Each returns structured findings (`severity`, step/trajectory refs, evidence, cluster key).
- **Validator** decodes every NDJSON row with `effect/Schema` and then checks document invariants (line-1 `meta`, contiguous `step_id`s, unique `action_id`s, content-part discriminators, canonical overlays, inclusive token accounting).

## ATIF v2.0

TraceKit emits `document_type: "trajectories"` NDJSON:

1. Line 1 is always `meta` with `schema_version: "ATIF-v2.0"`.
2. Optional `session` rows, then each `trajectory` followed by contiguous `step` rows.
3. `Action.canonical` carries the cross-harness overlay (`shell_command`, `file_read`, `file_write`, `subagent`, …) and `canonical.type` is populated.
4. Failure findings are appended as `extension` rows under namespace `io.github.mherzog4.tracekit.failures`.

The live spec is [ATIF v2.0](https://atif.harborframework.com/spec/v2.0). Vendored JSON Schemas live in `schemas/atif-v2.0/`.

Token metrics follow the inclusive accounting invariant (`input_tokens` includes cache reads/writes). Native pi `message.usage` (including `cost`) is preserved on `Step.metrics.extensions`.

## Adding a pure-TS failure detector

1. Create `src/detectors/my_detector.ts`. Do **not** import `effect`.
2. Export a function `(doc: DetectorDocument) => FailureFinding[]`.
3. Register it in `src/detectors/index.ts` and add the id to `DETECTOR_IDS` in `src/detectors/types.ts`.
4. Add a unit test in `tests/detectors.test.ts`.

```ts
import type { DetectorDocument, FailureFinding } from "./types.ts"

export function detectMyDetector(doc: DetectorDocument): FailureFinding[] {
  const findings: FailureFinding[] = []
  for (const trajectory of doc.trajectories) {
    // inspect trajectory.steps / actions; push structured findings
  }
  return findings
}
```

Findings are clustered by `(detector, cluster_key)` and can be emitted as `tracekit.failures` ATIF extension rows.

## Development

```bash
bun install
bun test
bun run typecheck
bun run build          # Node CLI bundle + compiled native binary
```

CI runs typecheck, `bun test`, the Node 22 CLI build, and a native `bun build --compile` binary.

## License

MIT © 2026 Matt Herzog
