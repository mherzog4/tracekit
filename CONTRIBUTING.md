# Contributing to TraceKit

TraceKit is a cross-harness coding-agent debugger. It normalizes Claude Code, Codex CLI, pi, opencode, Cursor, and Devin sessions to ATIF v2.0, clusters deterministic failure modes, and exports redacted trajectories.

This guide covers local setup, adding a pure TypeScript detector without learning Effect, adding a harness adapter, and anonymizing fixtures.

## Development setup

Requirements:

- [Bun](https://bun.sh) 1.4 or newer (CI uses 1.5.0)
- Node.js 22 or newer, for the Node CLI bundle

`bun.lock` uses `lockfileVersion` 2. Bun 1.2 and 1.3 fail `bun install` with `Unknown lockfile version`. Upgrade Bun, or run `bunx bun@1.5.0 install`. Do not delete `bun.lock` and regenerate it with an older Bun.

```bash
git clone https://github.com/mherzog4/tracekit.git
cd tracekit
bun install
bun test
bun run typecheck
bun run check:detectors
bun run build:node
```

Useful commands:

```bash
bun src/cli.ts --help
bun run check:docs
bun run benchmark:detectors
bun run build:lib
```

`bun run check:docs` fails when README commands, detector descriptions, or contributor docs drift from the code.

## Repository layout

| Path | Role |
| --- | --- |
| `src/cli.ts`, `src/cli/` | Effect CLI, flags, and exit codes |
| `src/hooks/` | Post-run hook parsing, single-session analysis, and install templates |
| `src/adapters/` | Harness parsers and discovery |
| `src/atif/` | ATIF v2.0 documents, validation, archives |
| `src/model/` | Plain TypeScript session and finding types |
| `src/detectors/` | Pure TypeScript failure-mode detectors |
| `src/redact/` | Secret, PII, and path redaction |
| `src/report/`, `src/export/` | Reports and ATIF / eval exports |
| `src/llm/` | Opt-in `--name-clusters` naming pass; unused by default reports |
| `src/ui/` | Optional localhost failure-cluster dashboard |
| `test/fixtures/` | Anonymized harness fixtures |
| `benchmarks/detectors/` | Labeled detector precision/recall cases |

Effect stays at the CLI, schema, and I/O boundary. Detectors and the session model are plain TypeScript.

## Add a pure TypeScript detector

You do not need Effect to add a detector. Detectors receive a `NormalizedSession` and return `Finding[]`. They must stay deterministic: same input, same findings, no I/O, no clocks, no randomness.

Worked example: add `repeated_read_loop`, which flags three or more consecutive reads of the same path.

### 1. Register the detector id

Add the id to the `DetectorId` union and `DETECTOR_IDS` in `src/model/types.ts`:

```ts
export type DetectorId =
  | "shell_retry_loop"
  | "edit_thrash"
  | "context_rot_post_compaction"
  | "hallucinated_path_or_tool"
  | "verification_skip"
  | "token_burn_no_progress"
  | "subagent_orphan"
  | "human_bailout"
  | "repeated_read_loop";
```

Keep `DETECTOR_IDS` in the same order you want `--detector` help to list.

### 2. Create the detector module

Create `src/detectors/repeated_read_loop.ts`. Import only local model helpers and `src/detectors/pure.ts`. Do **not** import `effect`, `@effect/*`, `node:fs`, `Date.now`, or `Math.random`.

```ts
import { findingId } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";
import { isReadAction, normalizeClusterKey, pathOf } from "./pure";

const MIN_REPEATS = 3;

export function detectRepeatedReadLoop(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    let path: string | undefined;
    let stepIds: number[] = [];
    let actionIds: string[] = [];

    const flush = () => {
      if (!path || stepIds.length < MIN_REPEATS) {
        path = undefined;
        stepIds = [];
        actionIds = [];
        return;
      }
      const clusterKey = normalizeClusterKey(path);
      findings.push({
        id: findingId("repeated_read_loop", trajectory.trajectoryId, stepIds, clusterKey),
        detector: "repeated_read_loop",
        severity: stepIds.length >= 5 ? "high" : "medium",
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepIds: [...stepIds],
        actionIds: [...actionIds],
        evidence: `Read the same path ${stepIds.length} times: ${path}`,
        clusterKey,
        details: { repeats: stepIds.length, path },
      });
      path = undefined;
      stepIds = [];
      actionIds = [];
    };

    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        const nextPath = pathOf(action);
        if (isReadAction(action) && nextPath) {
          if (path && nextPath === path) {
            stepIds.push(step.stepId);
            actionIds.push(action.actionId);
          } else {
            flush();
            path = nextPath;
            stepIds = [step.stepId];
            actionIds = [action.actionId];
          }
        } else {
          flush();
        }
      }
    }
    flush();
  }
  return findings;
}

export const repeatedReadLoopDetector: Detector = {
  id: "repeated_read_loop",
  detect: detectRepeatedReadLoop,
};
```

Finding rules:

- `id` comes from `findingId(detector, trajectoryId, stepIds, clusterKey)`
- `clusterKey` is a stable grouping key after `normalizeClusterKey`
- `evidence` is a short human-readable summary
- `severity` is `low`, `medium`, `high`, or `critical`

Reuse helpers in `src/detectors/pure.ts` (`actionFailed`, `isReadAction`, `isShellAction`, `commandOf`, `pathOf`) so the detector stays harness-agnostic. Prefer `action.canonicalType` (`shell_command`, `file_write`, `file_read`) over harness-specific tool names.

### 3. Register the detector

In `src/detectors/index.ts`, import the detector, append it to `DETECTORS`, and re-export the detect function:

```ts
import { repeatedReadLoopDetector } from "./repeated_read_loop";

export const DETECTORS: readonly Detector[] = [
  shellRetryLoopDetector,
  editThrashDetector,
  contextRotPostCompactionDetector,
  hallucinatedPathOrToolDetector,
  verificationSkipDetector,
  tokenBurnNoProgressDetector,
  subagentOrphanDetector,
  humanBailoutDetector,
  repeatedReadLoopDetector,
];

export { detectRepeatedReadLoop } from "./repeated_read_loop";
```

CLI `--detector` choices are derived from `DETECTOR_IDS`. No Effect CLI changes are required.

### 4. Add unit tests

Add cases to `test/detectors.test.ts` using `makeSession`, `step`, and `action` from `test/helpers.ts`. Cover at least one positive case, one negative case, and the threshold boundary.

```ts
import { detectRepeatedReadLoop } from "../src/detectors/repeated_read_loop";
import { action, makeSession, step } from "./helpers";

test("repeated_read_loop flags three reads of the same path", () => {
  const session = makeSession({
    steps: [
      step(1, "agent", "read", [action("r1", "Read", { path: "src/auth.ts" }, { canonicalType: "file_read" })]),
      step(2, "agent", "read", [action("r2", "Read", { path: "src/auth.ts" }, { canonicalType: "file_read" })]),
      step(3, "agent", "read", [action("r3", "Read", { path: "src/auth.ts" }, { canonicalType: "file_read" })]),
    ],
  });
  expect(detectRepeatedReadLoop(session)).toHaveLength(1);
});
```

### 5. Add labeled benchmark cases

Append positive, negative, boundary, and adversarial cases for the new detector to `benchmarks/detectors/synthetic.jsonl`, covering Claude Code, Codex CLI, and pi where the signal exists. Update `benchmarks/detectors/manifest.json`. Keep `benchmarks/detectors/thresholds.json` at precision/recall/F1 ≥ 0.90 on the synthetic split.

If you add a held-out case, put it in `benchmarks/detectors/held-out.jsonl` and keep it anonymized.

### 6. Document the detector

Add a row to the detector table in `README.md` with the id, definition, thresholds, and severity. `bun run check:docs` fails if the README table and `DETECTOR_IDS` diverge.

### 7. Verify

```bash
bun test test/detectors.test.ts
bun run check:detectors
bun run benchmark:detectors
bun run check:docs
bun test
bun run typecheck
```

`bun run check:detectors` walks detector imports transitively and fails on Effect packages, filesystem APIs, or clock/random usage.

## Add a harness adapter

Adapters turn a native session file into a `NormalizedSession`. Keep parsing in plain TypeScript. Discovery and file I/O stay in `src/adapters/`.

1. Register the harness in `src/adapters/registry.ts` (`HARNESS_NAMES`) and extend `HarnessName` in `src/model/types.ts`. CLI `--harness` choices, default discovery, and ATIF harness inference read the registry.
2. Add `src/adapters/<harness>.ts` that exports a parser returning a `NormalizedSession` with contiguous `stepId`s starting at 1, populated `canonicalType` / `command` / `path` via `fillAction` from `src/adapters/canonical-fill.ts`, and parent/child trajectory links when the harness records them.
3. Teach `discoverSessions` in `src/adapters/discover.ts` the default location, env override, filename pattern, and content sniff.
4. Dispatch the new harness from `loadOne` in `src/adapters/load.ts`.
5. Add anonymized fixtures under `test/fixtures/<harness>/` and adapter tests in `test/adapters.test.ts`. Round-trip the parsed session through ATIF with `sessionToAtifJsonl` and `validateAtifJsonl`.
6. Update the discovery table in `README.md`.

Adapter checklist:

- Tolerate a torn final JSONL line and skip blank lines
- Preserve tool errors (`errored`, `exitCode`) so detectors can see failures
- Map native compaction, forks, retries, and subagents onto ATIF lineage fields
- Do not require Effect inside the parser

## Anonymize fixtures

**Do not commit real session data.** That includes raw Claude Code, Codex CLI, pi, opencode, Cursor, Devin, or other harness logs from a personal machine, customer environment, or production agent.

Committed fixtures under `test/fixtures/` and `benchmarks/detectors/` must be synthetic or fully anonymized.

Procedure:

1. Copy the smallest native snippet that reproduces the bug or detector case.
2. Replace secrets, tokens, emails, phone numbers, account ids, and home-directory paths with the placeholders already used in fixtures (`sk-abcdefghijklmnopqrstuvwxyz`, `/home/alice/...`, `example.com` emails) or with TraceKit redaction markers.
3. Replace personal project names, hostnames, and internal URLs with generic values such as `/tmp/demo-app`.
4. Keep the structural fields adapters need: ids, parent links, tool names, exit codes, timestamps, and token counts.
5. Ingest and export the fixture, then scan the export:

```bash
bun src/cli.ts ingest --path test/fixtures/<harness>/<file>.jsonl --out /tmp/tracekit-fixture
bun src/cli.ts export --in /tmp/tracekit-fixture --format atif --out /tmp/tracekit-fixture.atif.jsonl
bun src/cli.ts export --in /tmp/tracekit-fixture.atif.jsonl --check-redaction
```

`--check-redaction` must exit 0. Also grep the fixture for leftover home paths, live-looking tokens, and personal emails.

6. If a fixture must contain a fake secret so redaction tests can assert replacement, use an obvious dummy value and keep it out of reports and exports.

Pull requests that add fixtures must confirm the files are anonymized. See `.github/PULL_REQUEST_TEMPLATE.md`.

## Tests and docs

- Put unit tests in `test/` and run them with `bun test`.
- Keep README detector descriptions aligned with detector behavior.
- Update `CONTRIBUTING.md` when the detector or adapter workflow changes.
- Run `bun run check:docs` before opening a pull request.

## Pull requests

- Keep the change focused.
- Include anonymized tests for detectors, adapters, CLI, or redaction behavior.
- Update docs when user-visible commands, flags, or detector definitions change.
- Do not commit `.tracekit/`, `.env`, raw session logs, or native binaries.

Report security issues, including redaction leaks, through [SECURITY.md](SECURITY.md). Do not open a public issue that contains secrets or unredacted session text.
