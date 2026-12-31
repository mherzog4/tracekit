# Corpus B: 50 comparable engineering tasks

This procedure runs the same 50 tasks on Claude Code, Codex CLI, and pi. Add opencode when a TraceKit adapter exists. Include only personal or explicitly permitted runs.

The task list is `benchmarks/atlas/corpora/tasks.json`.

## 1. Pin the workspace

Choose one repository revision and one model family. Record harness versions. Use the same timeout for every run.

## 2. Print the run plan

```bash
bun scripts/atlas-comparable-plan.ts
```

The plan lists 50 tasks × 3 harnesses = 150 runs. Each run uses the task prompt unchanged.

## 3. Execute each task

For every task and harness:

1. Create a clean working tree at the pinned revision.
2. Start the harness in that tree.
3. Send the task `prompt` exactly as written.
4. Let the session finish or hit the shared timeout.
5. Keep the native session file.

Do not reuse a session across tasks. Do not change the prompt per harness.

Suggested collection layout:

```text
atlas-runs/
  claude-code/T01.jsonl
  codex-cli/T01.jsonl
  pi/T01.jsonl
  ...
```

Native discovery also works if each harness writes into its default session directory. Prefer `--path` so the corpus contains only these runs.

## 4. Ingest the collected sessions

```bash
bun src/cli.ts ingest --path atlas-runs --out .tracekit-comparable
```

Expect one session per task per harness, 150 sessions when all three harnesses complete. Missing runs stay missing; do not impute them.

## 5. Review exclusions, then generate the atlas

```bash
bun src/cli.ts atlas \
  --in .tracekit-comparable \
  --corpus comparable-tasks \
  --consent personal \
  --exclude-file atlas.exclusions \
  --review-exclusions \
  --out atlas-comparable

# inspect atlas-comparable/exclusions-review.json

bun src/cli.ts atlas \
  --in .tracekit-comparable \
  --corpus comparable-tasks \
  --consent personal \
  --exclude-file atlas.exclusions \
  --accept-exclusions \
  --out atlas-comparable
```

## 6. Verify

```bash
bun src/cli.ts atlas --in atlas-comparable --check-redaction
```

Compare harnesses only within this controlled corpus, and only after reading `benchmarks/atlas/METHODOLOGY.md`. Do not present the result as a universal harness ranking.

## opencode

When TraceKit gains an opencode adapter, add opencode to the run plan, collect those sessions, and ingest them with the others. Until then, omit opencode.
