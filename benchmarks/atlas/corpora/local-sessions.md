# Corpus A: 200+ existing local sessions

This procedure uses sessions already on the machine. Include only personal sessions or sessions you are explicitly permitted to analyze.

## 1. Ingest

```bash
bun src/cli.ts ingest --out .tracekit
```

Confirm `session_count` is at least 200. If discovery finds fewer sessions, add explicit roots:

```bash
bun src/cli.ts ingest --path ~/.claude/projects --path ~/.codex/sessions --path ~/.pi/agent/sessions --out .tracekit
```

Do not ingest directories you are not permitted to analyze.

## 2. Write an exclusion list

Copy `benchmarks/atlas/exclusions.example.txt` and list every directory or project that must not appear in the atlas.

```bash
cp benchmarks/atlas/exclusions.example.txt atlas.exclusions
```

## 3. Review exclusions before any metrics

```bash
bun src/cli.ts atlas \
  --in .tracekit \
  --corpus local-sessions \
  --consent personal \
  --exclude-file atlas.exclusions \
  --review-exclusions \
  --out atlas-local
```

Read `atlas-local/exclusions-review.json`. Confirm every excluded directory and project, and confirm that remaining sessions are personal or permitted.

## 4. Generate metrics, charts, and the local dataset

```bash
bun src/cli.ts atlas \
  --in .tracekit \
  --corpus local-sessions \
  --consent personal \
  --exclude-file atlas.exclusions \
  --accept-exclusions \
  --out atlas-local
```

The command writes deterministic JSON/CSV metrics and SVG shock charts of failure modes and wasted tokens and cost by harness.

## 5. Verify redaction and reproducibility

```bash
bun src/cli.ts atlas --in atlas-local --check-redaction
bun src/cli.ts atlas \
  --in .tracekit \
  --corpus local-sessions \
  --consent personal \
  --exclude-file atlas.exclusions \
  --accept-exclusions \
  --out atlas-local-repeat
diff -u atlas-local/metrics.json atlas-local-repeat/metrics.json
diff -u atlas-local/charts/shock-wasted-tokens.svg atlas-local-repeat/charts/shock-wasted-tokens.svg
```

Manually review a sample of `atlas-local/hf-dataset/` before any publication.

## 6. Publishing

Leave the dataset local unless you explicitly opt in to publish after the redaction check and sample review. This pipeline does not upload.
