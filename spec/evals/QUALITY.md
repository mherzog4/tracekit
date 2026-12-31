# TraceKit export quality, schemas, and deduplication

`--format evals`, `--format sft`, and `--format dpo` emit versioned JSONL. Every row is validated against the matching schema in `src/export/jsonschema/` before it is written. Redaction stays on unless `--no-redact` is passed.

## Schemas

| Format | `schema_version` | Schema |
| --- | --- | --- |
| evals | `tracekit.eval.v1` | `eval-case.schema.json` |
| sft | `tracekit.sft.v1` | `sft-example.schema.json` |
| dpo | `tracekit.dpo.v1` | `dpo-pair.schema.json` |

Eval cases are centered on each detector finding. A case includes the original instruction, preceding context, the failure step, tool outputs, environment hints, and deterministic checks. Sessions with no findings emit a success replay case unless `--only-failures` is set.

`--harbor-out <dir>` materializes one Harbor task directory per eval case (`instruction.md`, `task.toml`, `environment/Dockerfile`, `tests/test.sh`, `solution/solve.sh`).

## Quality scores

Scores are deterministic functions of the normalized session. They do not use clocks, randomness, or model judges. Values are clamped to `[0, 1]` and rounded to three decimals.

### Trajectory / SFT score

| Weight | Signal |
| --- | --- |
| 0.25 | `1` if status is `completed` or unset, `0.5` for other non-cancelled statuses, `0` if cancelled |
| 0.20 | `1` when the trajectory has no `high` or `critical` findings |
| 0.15 | `1 - min(1, finding_count / 5)` |
| 0.15 | `1` when the trajectory made no successful writes, or a later verification command succeeded |
| 0.10 | `1` when both a user step and an agent step exist |
| 0.10 | `1` when some agent step has text or actions |
| 0.05 | `1` when session id, trajectory id, and harness are present |

SFT keeps successful trajectories and recovered continuations (agent work after the last finding with no errored actions). `--only-failures` still applies at session filter time.

### DPO score

Pairs share the same initial task and context. Chosen is a successful or recovered continuation; rejected is the failing continuation.

| Weight | Signal |
| --- | --- |
| 0.30 | `clamp(chosen_trajectory_score - rejected_trajectory_score, 0, 1)` |
| 0.20 | chosen trajectory has no `high` or `critical` findings |
| 0.15 | rejected trajectory has findings, is cancelled, or is the failing prefix of a recovery pair |
| 0.15 | prompt contains the shared user task |
| 0.10 | both continuations are non-empty |
| 0.10 | pair provenance is present |

`--format dpo --min-quality <0..1>` drops pairs below the threshold. The default is `0`.

Fork pairs come from pi and Claude Code sibling trajectories (`parentReason: "fork"`). Recovery pairs use the prefix before the first finding as the prompt, the failing window as rejected, and the full continuation from the first finding as chosen.

## Deduplication

Exact duplicates hash a canonical JSON encoding of the example payload (messages, or prompt/chosen/rejected, or eval instruction/failure/messages/checks).

Near-duplicates use token 3-shingle Jaccard similarity on lowercased, whitespace-collapsed text. Pairs at or above `0.92` are treated as duplicates.

When two examples collide, the higher quality row is kept. Ties keep the lexicographically smaller `id`. Output order is by `id`.
