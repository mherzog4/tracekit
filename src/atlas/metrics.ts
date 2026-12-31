import { runDetectors } from "../detectors/index";
import type { DetectorId, Finding, NormalizedSession } from "../model/types";
import { DETECTOR_IDS } from "../model/types";
import { DEFAULT_PRICE_TABLE, type PriceTable } from "../report/prices";
import { buildWasteReport, type CostBreakdown, type WasteBucket } from "../report/waste";
import { ATLAS_METHODOLOGY } from "./methodology";
import { sha256Hex, stableStringify } from "./stable";
import {
  ATLAS_SCHEMA_VERSION,
  type AtlasBucket,
  type AtlasCorpusKind,
  type AtlasHarnessModeBucket,
  type AtlasMetrics,
  type AtlasSessionMetric,
} from "./types";

const EMPTY_COST: CostBreakdown = {
  reported_usd: 0,
  estimated_usd: 0,
  unknown_tokens: 0,
  unknown_steps: 0,
  known_usd: 0,
};

export function corpusDigest(sessions: NormalizedSession[]): string {
  const canonical = sessions
    .map((session) => ({
      sessionId: session.sessionId,
      harness: session.harness,
      cwd: session.cwd ?? null,
      sourcePath: session.sourcePath,
      trajectories: session.trajectories.map((trajectory) => ({
        trajectoryId: trajectory.trajectoryId,
        model: trajectory.model ?? null,
        status: trajectory.status ?? null,
        parentTrajectoryId: trajectory.parentTrajectoryId ?? null,
        cwd: trajectory.cwd ?? null,
        steps: trajectory.steps.map((step) => ({
          stepId: step.stepId,
          source: step.source,
          text: step.text,
          model: step.model ?? null,
          metrics: step.metrics ?? null,
          originalTrajectoryId: step.originalTrajectoryId ?? null,
          compaction: step.compaction ?? null,
          actions: step.actions.map((action) => ({
            actionId: action.actionId,
            name: action.name,
            arguments: action.arguments,
            outputText: action.outputText,
            errored: action.errored,
            command: action.command ?? null,
            path: action.path ?? null,
            exitCode: action.exitCode ?? null,
            childTrajectoryId: action.childTrajectoryId ?? null,
            canonicalType: action.canonicalType ?? null,
          })),
        })),
      })),
    }))
    .sort((a, b) => a.sessionId.localeCompare(b.sessionId) || a.sourcePath.localeCompare(b.sourcePath));
  return sha256Hex(stableStringify(canonical));
}

export function buildAtlasMetrics(
  sessions: NormalizedSession[],
  options: {
    corpusKind: AtlasCorpusKind;
    excludedCount: number;
    table?: PriceTable;
  },
): AtlasMetrics {
  const table = options.table ?? DEFAULT_PRICE_TABLE;
  const ordered = [...sessions].sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  const findings = ordered.flatMap((session) => runDetectors(session));
  const waste = buildWasteReport(ordered, findings, table);
  const harnesses = unique(ordered.map((session) => session.harness)).sort();
  const models = unique(ordered.flatMap((session) => sessionModels(session))).sort();

  return {
    schema_version: ATLAS_SCHEMA_VERSION,
    corpus: {
      kind: options.corpusKind,
      sha256: corpusDigest(ordered),
      session_count: ordered.length + options.excludedCount,
      included_session_count: ordered.length,
      excluded_session_count: options.excludedCount,
      harnesses,
      models,
    },
    methodology: ATLAS_METHODOLOGY,
    price_table_version: table.version,
    totals: {
      finding_count: findings.length,
      wasted_tokens: waste.totals.wasted_tokens,
      cost: waste.totals.cost,
    },
    by_harness: fillHarnessBuckets(ordered, findings, waste.by_harness, table),
    by_failure_mode: fillDetectorBuckets(ordered, findings, waste.by_failure_mode, table),
    by_model: waste.by_model.map((bucket) => toBucket(bucket, countSessionsForModel(ordered, bucket.key))),
    by_harness_and_mode: harnessModeBuckets(ordered, findings, table),
    sessions: ordered.map((session) => sessionMetric(session, table)),
  };
}

export function renderAtlasMarkdown(metrics: AtlasMetrics): string {
  const lines = [
    "# Harness Failure Atlas",
    "",
    metrics.methodology.ranking_disclaimer,
    "",
    `- Corpus: ${metrics.corpus.kind}`,
    `- Corpus SHA-256: \`${metrics.corpus.sha256}\``,
    `- Included sessions: ${metrics.corpus.included_session_count}`,
    `- Excluded sessions: ${metrics.corpus.excluded_session_count}`,
    `- Findings: ${metrics.totals.finding_count}`,
    `- Wasted tokens: ${metrics.totals.wasted_tokens}`,
    `- Known wasted USD: ${formatUsd(metrics.totals.cost.known_usd)} (reported ${formatUsd(metrics.totals.cost.reported_usd)}, estimated ${formatUsd(metrics.totals.cost.estimated_usd)})`,
    `- Unknown-cost tokens: ${metrics.totals.cost.unknown_tokens} across ${metrics.totals.cost.unknown_steps} steps`,
    "",
    "## Methodology",
    "",
    `- Sampling: ${metrics.methodology.sampling}`,
    `- Exclusions: ${metrics.methodology.exclusions}`,
    `- Overlap handling: ${metrics.methodology.overlap_handling}`,
    `- Unknown cost: ${metrics.methodology.unknown_cost_handling}`,
    `- Privacy screening: ${metrics.methodology.privacy_screening}`,
    "",
    "## Limitations",
    "",
    ...metrics.methodology.limitations.map((item) => `- ${item}`),
    "",
    "## Waste by harness",
    "",
    ...bucketLines(metrics.by_harness),
    "",
    "## Waste by failure mode",
    "",
    ...bucketLines(metrics.by_failure_mode),
    "",
    "## Charts",
    "",
    "- `charts/shock-wasted-tokens.svg`",
    "- `charts/shock-wasted-cost.svg`",
    "- `charts/failure-modes-by-harness.svg`",
    "",
  ];
  return `${lines.join("\n")}\n`;
}

function fillHarnessBuckets(
  sessions: NormalizedSession[],
  findings: Finding[],
  buckets: WasteBucket[],
  table: PriceTable,
): AtlasBucket[] {
  const byKey = new Map(buckets.map((bucket) => [bucket.key, bucket]));
  const harnesses = unique(sessions.map((session) => session.harness)).sort();
  return harnesses.map((harness) => {
    const bucket = byKey.get(harness);
    const sessionCount = sessions.filter((session) => session.harness === harness).length;
    if (bucket) return toBucket(bucket, sessionCount);
    const harnessFindings = findings.filter((finding) => sessionHarness(finding, sessions) === harness);
    const waste = buildWasteReport(
      sessions.filter((session) => session.harness === harness),
      harnessFindings,
      table,
    );
    return {
      key: harness,
      session_count: sessionCount,
      finding_count: harnessFindings.length,
      wasted_tokens: waste.totals.wasted_tokens,
      cost: waste.totals.cost,
    };
  });
}

function fillDetectorBuckets(
  sessions: NormalizedSession[],
  findings: Finding[],
  buckets: WasteBucket[],
  table: PriceTable,
): AtlasBucket[] {
  const byKey = new Map(buckets.map((bucket) => [bucket.key, bucket]));
  return DETECTOR_IDS.map((detector) => {
    const bucket = byKey.get(detector);
    if (bucket) return toBucket(bucket, sessionsWithDetector(sessions, findings, detector));
    return {
      key: detector,
      session_count: 0,
      finding_count: 0,
      wasted_tokens: 0,
      cost: { ...EMPTY_COST },
    };
  }).sort((a, b) => b.wasted_tokens - a.wasted_tokens || a.key.localeCompare(b.key));
}

function harnessModeBuckets(
  sessions: NormalizedSession[],
  findings: Finding[],
  table: PriceTable,
): AtlasHarnessModeBucket[] {
  const harnesses = unique(sessions.map((session) => session.harness)).sort();
  const rows: AtlasHarnessModeBucket[] = [];
  for (const harness of harnesses) {
    const harnessSessions = sessions.filter((session) => session.harness === harness);
    for (const detector of DETECTOR_IDS) {
      const subset = findings.filter(
        (finding) => finding.detector === detector && sessionHarness(finding, sessions) === harness,
      );
      const waste = buildWasteReport(harnessSessions, subset, table);
      rows.push({
        harness,
        detector,
        finding_count: subset.length,
        wasted_tokens: waste.totals.wasted_tokens,
        cost: waste.totals.cost,
      });
    }
  }
  return rows;
}

function sessionMetric(session: NormalizedSession, table: PriceTable): AtlasSessionMetric {
  const findings = runDetectors(session);
  const waste = buildWasteReport([session], findings, table);
  const models = sessionModels(session);
  return {
    session_id: session.sessionId,
    harness: session.harness,
    model: models.length === 1 ? models[0]! : models.join(","),
    finding_count: findings.length,
    wasted_tokens: waste.totals.wasted_tokens,
    cost: waste.totals.cost,
    detectors: unique(findings.map((finding) => finding.detector)).sort(),
  };
}

function toBucket(bucket: WasteBucket, sessionCount: number): AtlasBucket {
  return {
    key: bucket.key,
    session_count: sessionCount,
    finding_count: bucket.finding_count,
    wasted_tokens: bucket.wasted_tokens,
    cost: bucket.cost,
  };
}

function sessionsWithDetector(sessions: NormalizedSession[], findings: Finding[], detector: DetectorId): number {
  const ids = new Set(findings.filter((finding) => finding.detector === detector).map((finding) => finding.sessionId));
  return sessions.filter((session) => ids.has(session.sessionId)).length;
}

function countSessionsForModel(sessions: NormalizedSession[], model: string): number {
  return sessions.filter((session) => sessionModels(session).includes(model)).length;
}

export function sessionModels(session: NormalizedSession): string[] {
  const models = new Set<string>();
  for (const trajectory of session.trajectories) {
    if (trajectory.steps.length === 0) {
      models.add(trajectory.model ?? "unknown");
      continue;
    }
    for (const step of trajectory.steps) {
      models.add(step.model ?? trajectory.model ?? "unknown");
    }
  }
  if (models.size === 0) models.add("unknown");
  return [...models].sort();
}

function sessionHarness(finding: Finding, sessions: NormalizedSession[]): string {
  return sessions.find((session) => session.sessionId === finding.sessionId)?.harness ?? "unknown";
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function bucketLines(buckets: AtlasBucket[]): string[] {
  if (buckets.length === 0) return ["None."];
  return buckets.map(
    (bucket) =>
      `- ${bucket.key}: ${bucket.session_count} sessions, ${bucket.finding_count} findings, ${bucket.wasted_tokens} tokens, known ${formatUsd(bucket.cost.known_usd)}, unknown tokens ${bucket.cost.unknown_tokens}`,
  );
}

function formatUsd(value: number): string {
  return `$${value.toFixed(4)}`;
}
