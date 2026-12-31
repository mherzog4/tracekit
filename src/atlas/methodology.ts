import { WASTE_ATTRIBUTION } from "../report/waste";
import type { AtlasMethodology } from "./types";

export const ATLAS_RANKING_DISCLAIMER =
  "These results describe the screened local corpus only. They are not a universal ranking of Claude Code, Codex CLI, pi, or any other harness.";

export const ATLAS_METHODOLOGY: AtlasMethodology = {
  sampling:
    "Two documented corpora are supported. The local-sessions corpus uses existing sessions already on the operator's machine after default discovery or explicit --path overrides; the comparable-tasks corpus uses the same 50 engineering tasks run independently on Claude Code, Codex CLI, and pi. Sessions are included only when the operator attests they are personal or explicitly permitted. The fixture corpus is a small anonymized stand-in used to reproduce the pipeline in CI.",
  exclusions:
    "An exclusion list of directories or project names is applied before any metrics, charts, or dataset artifacts are written. The pipeline writes exclusions-review.json first. Metrics and public artifacts are produced only after the operator accepts that review with --accept-exclusions.",
  overlap_handling: WASTE_ATTRIBUTION,
  unknown_cost_handling:
    "Reported step cost is used when present; otherwise the versioned offline price table estimates cost from tokens and model. Unknown cost is reported as unknown_tokens and unknown_steps and is never treated as zero dollars. Charts of wasted cost plot known USD only and label unknown-cost tokens separately.",
  privacy_screening:
    "Only personal or explicitly permitted sessions are eligible. Excluded directories and projects are removed before aggregation. Public metrics, charts, reports, and the Hugging Face dataset are redacted and then scanned with the same residual-sensitive-data check as `tracekit export --check-redaction`. Generation fails closed if any residual secret, PII, or home path remains. Publishing is never automatic.",
  limitations: [
    "Detector findings are deterministic heuristics, not human labels, and can miss or over-flag failures.",
    "Local-session corpora mix tasks, models, dates, and operator skill; harness totals are not controlled comparisons.",
    "The comparable-tasks corpus is comparable only when the same prompts, repository revision, timeout, and model family are used.",
    "Wasted tokens attribute cost to steps referenced by findings; they do not measure task success or user value.",
    "Unknown cost is incomplete accounting, not a zero-cost result.",
    "Automatic redaction does not guarantee removal of every secret. Review a sample before any publication.",
    "opencode is omitted until a TraceKit adapter exists.",
    ATLAS_RANKING_DISCLAIMER,
  ],
  ranking_disclaimer: ATLAS_RANKING_DISCLAIMER,
};
