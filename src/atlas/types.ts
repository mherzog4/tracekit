import type { DetectorId, HarnessName } from "../model/types";
import type { CostBreakdown } from "../report/waste";

export const ATLAS_SCHEMA_VERSION = "tracekit.atlas.v1";
export const ATLAS_DATASET_NAME = "harness-failure-atlas";
export const ATLAS_FIXED_CREATE_TIME = "1970-01-01T00:00:00Z";

export type AtlasConsent = "personal" | "permitted";
export type AtlasCorpusKind = "fixture" | "local-sessions" | "comparable-tasks";

export const ATLAS_HARNESSES: readonly HarnessName[] = [
  "claude-code",
  "codex-cli",
  "pi",
  "opencode",
  "cursor",
  "devin",
];

export interface AtlasCost extends CostBreakdown {}

export interface AtlasBucket {
  key: string;
  session_count: number;
  finding_count: number;
  wasted_tokens: number;
  cost: AtlasCost;
}

export interface AtlasHarnessModeBucket {
  harness: string;
  detector: DetectorId | string;
  finding_count: number;
  wasted_tokens: number;
  cost: AtlasCost;
}

export interface AtlasSessionMetric {
  session_id: string;
  harness: string;
  model: string;
  finding_count: number;
  wasted_tokens: number;
  cost: AtlasCost;
  detectors: string[];
}

export interface AtlasMethodology {
  sampling: string;
  exclusions: string;
  overlap_handling: string;
  unknown_cost_handling: string;
  privacy_screening: string;
  limitations: string[];
  ranking_disclaimer: string;
}

export interface AtlasMetrics {
  schema_version: typeof ATLAS_SCHEMA_VERSION;
  corpus: {
    kind: AtlasCorpusKind;
    sha256: string;
    session_count: number;
    included_session_count: number;
    excluded_session_count: number;
    harnesses: string[];
    models: string[];
  };
  methodology: AtlasMethodology;
  price_table_version: string;
  totals: {
    finding_count: number;
    wasted_tokens: number;
    cost: AtlasCost;
  };
  by_harness: AtlasBucket[];
  by_failure_mode: AtlasBucket[];
  by_model: AtlasBucket[];
  by_harness_and_mode: AtlasHarnessModeBucket[];
  sessions: AtlasSessionMetric[];
}

export interface ExclusionRule {
  raw: string;
  kind: "path" | "project";
  normalized: string;
}

export interface ExclusionDecision {
  session_id: string;
  harness: string;
  cwd: string | null;
  source_path: string;
  included: boolean;
  reason: string;
  matched_rule: string | null;
}

export interface ExclusionReview {
  schema_version: typeof ATLAS_SCHEMA_VERSION;
  consent: AtlasConsent;
  corpus_kind: AtlasCorpusKind;
  rules: ExclusionRule[];
  included_count: number;
  excluded_count: number;
  included: ExclusionDecision[];
  excluded: ExclusionDecision[];
  review_required: true;
  accepted: boolean;
}

export interface AtlasRunOptions {
  sessions: import("../model/types").NormalizedSession[];
  outDir: string;
  consent: AtlasConsent;
  corpusKind: AtlasCorpusKind;
  exclusions?: string[];
  exclusionFile?: string;
  acceptExclusions?: boolean;
  reviewOnly?: boolean;
  priceTable?: import("../report/prices").PriceTable;
  publish?: boolean;
}

export interface AtlasRunResult {
  ok: true;
  command: "atlas";
  out: string;
  review_only: boolean;
  corpus_sha256: string;
  included_session_count: number;
  excluded_session_count: number;
  files: string[];
  redaction: {
    ok: true;
    checked_files: string[];
  };
  published: false;
}
