# Harness Failure Atlas

Single-command, local pipeline that aggregates TraceKit failure findings into deterministic JSON/CSV metrics, shock charts of wasted tokens and cost by harness, and a Hugging Face-ready dataset.

Read [METHODOLOGY.md](METHODOLOGY.md) before interpreting any numbers. Results are not a universal harness ranking.

## Fixture pipeline (CI, no network)

From a checkout:

```bash
bun src/cli.ts atlas --fixture --consent personal --exclude-file benchmarks/atlas/fixture/exclusions.txt --review-exclusions --out /tmp/atlas-review
# inspect /tmp/atlas-review/exclusions-review.json
bun src/cli.ts atlas --fixture --consent personal --exclude-file benchmarks/atlas/fixture/exclusions.txt --accept-exclusions --out /tmp/atlas-fixture
bun src/cli.ts atlas --in /tmp/atlas-fixture --check-redaction
```

Or:

```bash
bun run atlas:fixture
```

The fixture includes Claude Code, Codex CLI, and pi sessions plus one excluded `secret-client` project. Two runs on the same input write identical metrics and charts.

## Corpus A: 200+ existing local sessions

See [corpora/local-sessions.md](corpora/local-sessions.md).

## Corpus B: 50 comparable engineering tasks

See [corpora/comparable-tasks.md](corpora/comparable-tasks.md). Add opencode when its adapter exists.

## Outputs

| Path | Contents |
| --- | --- |
| `exclusions-review.json` | Local review of included and excluded sessions. Written first. |
| `metrics.json` | Deterministic aggregate metrics and methodology. |
| `metrics-by-harness.csv` | Failure counts, wasted tokens, and cost by harness. |
| `metrics-by-failure-mode.csv` | Same metrics by detector. |
| `metrics-by-harness-mode.csv` | Cross-tab of harness and failure mode. |
| `sessions.csv` | Per-session metrics. |
| `charts/*.svg` | Shock charts of wasted tokens, known cost, and failure modes by harness. |
| `report.md` | Human-readable atlas report with limitations. |
| `hf-dataset/` | Local Hugging Face-ready dataset and card. Not uploaded. |
| `redaction-check.json` | Result of the residual-sensitive-data scan. |

Publishing `hf-dataset/` requires a separate explicit opt-in after `--check-redaction` and a manual sample review. `tracekit atlas --publish` is rejected.

## Privacy

Pass `--consent personal` or `--consent permitted`. Redaction is mandatory. Generation fails closed if the redaction check finds residual sensitive data.
