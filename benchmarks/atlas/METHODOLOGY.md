# Harness Failure Atlas methodology

This document defines how TraceKit builds the Harness Failure Atlas. The atlas is a reproducible local analysis of coding-agent failures. It is **not** a universal ranking of Claude Code, Codex CLI, pi, or any other harness.

## Sampling

Two corpora are in scope.

1. **Local sessions.** Existing sessions already on the operator's machine, discovered from the default Claude Code, Codex CLI, and pi locations or from explicit `--path` overrides. The documented target is **200 or more** sessions. Smaller corpora can still run, but they are labeled as incomplete for the local-sessions procedure.
2. **Comparable tasks.** The same **50** engineering tasks in `corpora/tasks.json`, each run independently on Claude Code, Codex CLI, and pi, using the same repository revision, prompt, timeout, and model family. Add opencode when a TraceKit adapter exists.

A third **fixture** corpus exists only to reproduce the pipeline in CI. It is anonymized, tiny, and not a scientific sample.

Sessions are included only when the operator passes `--consent personal` or `--consent permitted`. Any other consent value is rejected.

## Exclusions

Operators supply an exclusion list of directories or project names with `--exclude` and/or `--exclude-file`. Matching rules:

- A value containing a path separator, `~`, or a leading `.` is treated as a directory prefix and matched against session `cwd` and `sourcePath`.
- A bare name is treated as a project and matched against any path segment.

The pipeline writes `exclusions-review.json` **before** any metrics, charts, report, or dataset. Public artifacts are written only after `--accept-exclusions`. `--review-exclusions` stops after the review file.

Excluded sessions do not contribute findings, wasted tokens, cost, charts, or dataset rows.

## Overlap handling

Waste attribution follows the same rules as `tracekit report`:

- A step is wasted when at least one finding references it.
- Overlapping findings on the same step count that step once in the overall total.
- Per failure-mode rows may share a step; the cross-harness total still counts it once.
- Fork-prefix steps copied onto a child trajectory (`originalTrajectoryId`) are counted only on the original trajectory.
- Findings with no step ids attribute the trajectory's non-prefix steps.

## Unknown-cost handling

- Harness-reported step cost is used when present.
- Otherwise the versioned offline price table estimates cost from tokens and model.
- If neither reported cost nor a price-table match exists, the step is unknown.
- Unknown cost is reported as `unknown_tokens` and `unknown_steps`.
- Unknown cost is **never** treated as zero dollars.
- Cost charts plot known USD only and label unknown-cost tokens separately.

## Privacy screening

- Include only personal or explicitly permitted sessions.
- Apply and review exclusions before aggregation.
- Redact public metrics, CSV, charts, the markdown report, and the Hugging Face dataset with TraceKit's default secret, PII, and home-path rules.
- Scan those artifacts with the same residual-sensitive-data check as `tracekit export --check-redaction`.
- Fail closed: if residual sensitive data remains, public artifacts are not emitted.
- `exclusions-review.json` stays a local operator file because it must show directories under review. It is not part of the Hugging Face dataset.
- Automatic redaction does not guarantee removal of every secret. Review a sample before any publication.
- Publishing to Hugging Face is never automatic. Local generation is the default. Upload requires a separate explicit opt-in after review.

## Limitations

- Detector findings are deterministic heuristics, not human labels.
- Local-session corpora mix tasks, models, dates, and operator skill. Harness totals from that corpus are not controlled comparisons.
- The comparable-tasks corpus is comparable only when every harness receives the same prompts, repository revision, timeout, and model family.
- Wasted tokens attribute cost to steps referenced by findings. They do not measure task success or user value.
- Unknown cost is incomplete accounting.
- opencode is omitted until a TraceKit adapter exists.
- Results describe the screened corpus only. They must not be presented as a universal harness ranking.

## Determinism

Given the same sessions, exclusion list, consent, and price table, two runs write identical `metrics.json`, CSV files, SVG charts, and Hugging Face dataset files. Charts are SVG with fixed geometry. ATIF `create_time` is pinned. Wall-clock timestamps are omitted from public metrics.
