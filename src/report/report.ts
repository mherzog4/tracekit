import { clusterFindings, type FailureCluster } from "../cluster/cluster";
import { runDetectors } from "../detectors/index";
import type { LlmUsageReport } from "../llm/types";
import type { Finding, NormalizedSession } from "../model/types";
import { DEFAULT_PRICE_TABLE, type PriceTable } from "./prices";
import { buildWasteReport, type WasteReport } from "./waste";

export interface ReportDocument {
  generated_at: string;
  session_count: number;
  finding_count: number;
  cluster_count: number;
  clusters: FailureCluster[];
  findings: Finding[];
  waste: WasteReport;
  llm?: LlmUsageReport;
}

export function buildReport(
  sessions: NormalizedSession[],
  generatedAt = new Date().toISOString(),
  table: PriceTable = DEFAULT_PRICE_TABLE,
  findings?: Finding[],
): ReportDocument {
  const resolved = findings ?? sessions.flatMap((session) => runDetectors(session));
  return buildReportFromFindings(sessions, resolved, generatedAt, table);
}

export function buildReportFromFindings(
  sessions: NormalizedSession[],
  findings: Finding[],
  generatedAt = new Date().toISOString(),
  table: PriceTable = DEFAULT_PRICE_TABLE,
): ReportDocument {
  const clusters = clusterFindings(findings);
  return {
    generated_at: generatedAt,
    session_count: sessions.length,
    finding_count: findings.length,
    cluster_count: clusters.length,
    clusters,
    findings,
    waste: buildWasteReport(sessions, findings, table),
  };
}

export function renderMarkdown(report: ReportDocument): string {
  const lines: string[] = [
    "# TraceKit failure-mode report",
    "",
    `- Sessions: ${report.session_count}`,
    `- Findings: ${report.finding_count}`,
    `- Clusters: ${report.cluster_count}`,
    `- Wasted tokens: ${report.waste.totals.wasted_tokens}`,
    `- Known wasted USD: ${formatUsd(report.waste.totals.cost.known_usd)} (reported ${formatUsd(report.waste.totals.cost.reported_usd)}, estimated ${formatUsd(report.waste.totals.cost.estimated_usd)})`,
    `- Unknown-cost tokens: ${report.waste.totals.cost.unknown_tokens} across ${report.waste.totals.cost.unknown_steps} steps`,
    "",
    report.waste.attribution,
    "",
  ];
  if (report.llm) {
    lines.push(
      `- LLM naming: ${report.llm.provider}/${report.llm.model} calls=${report.llm.calls} cache_hits=${report.llm.cache_hits} fallbacks=${report.llm.fallbacks} tokens=${report.llm.input_tokens + report.llm.output_tokens} estimated_usd=$${report.llm.estimated_usd.toFixed(4)}`,
    );
    lines.push("");
  }
  lines.push("## Waste by failure mode");
  lines.push("");
  lines.push(...wasteTable(report.waste.by_failure_mode));
  lines.push("");
  lines.push("## Waste by harness");
  lines.push("");
  lines.push(...wasteTable(report.waste.by_harness));
  lines.push("");
  lines.push("## Waste by model");
  lines.push("");
  lines.push(...wasteTable(report.waste.by_model));
  lines.push("");
  if (report.clusters.length === 0) {
    lines.push("No failure modes detected.");
    return lines.join("\n") + "\n";
  }
  for (const cluster of report.clusters) {
    lines.push(`## ${cluster.label ?? `${cluster.detector} · ${cluster.severity} · ${cluster.count}`}`);
    lines.push("");
    if (cluster.label) {
      lines.push(`${cluster.detector} · ${cluster.severity} · ${cluster.count}`);
      lines.push("");
    }
    if (cluster.summary) {
      lines.push(cluster.summary);
      lines.push("");
    }
    lines.push(`Cluster key: \`${cluster.clusterKey}\``);
    lines.push("");
    for (const finding of cluster.findings) {
      lines.push(
        `- \`${finding.sessionId}\` / \`${finding.trajectoryId}\` steps ${finding.stepIds.join(", ") || "n/a"}: ${finding.evidence}`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

export function renderTable(report: ReportDocument): string {
  const lines = [
    "TraceKit failure-mode report",
    `sessions=${report.session_count} findings=${report.finding_count} clusters=${report.cluster_count} wasted_tokens=${report.waste.totals.wasted_tokens} known_usd=${formatUsd(report.waste.totals.cost.known_usd)} unknown_tokens=${report.waste.totals.cost.unknown_tokens}`,
    "",
    pad("mode", 28) + pad("findings", 10) + pad("tokens", 12) + pad("known_usd", 12) + "unknown_tok",
  ];
  for (const bucket of report.waste.by_failure_mode) {
    lines.push(
      pad(bucket.key, 28) +
        pad(String(bucket.finding_count), 10) +
        pad(String(bucket.wasted_tokens), 12) +
        pad(formatUsd(bucket.cost.known_usd), 12) +
        String(bucket.cost.unknown_tokens),
    );
  }
  if (report.waste.by_failure_mode.length === 0) {
    lines.push("(no failure modes)");
  }
  if (report.clusters.some((cluster) => cluster.label)) {
    lines.push("");
    lines.push(pad("cluster", 28) + pad("findings", 10) + "label");
    for (const cluster of report.clusters) {
      lines.push(pad(cluster.detector, 28) + pad(String(cluster.count), 10) + (cluster.label ?? cluster.clusterKey));
    }
  }
  if (report.llm) {
    lines.push("");
    lines.push(
      `llm provider=${report.llm.provider} model=${report.llm.model} calls=${report.llm.calls} cache_hits=${report.llm.cache_hits} fallbacks=${report.llm.fallbacks} tokens=${report.llm.input_tokens + report.llm.output_tokens} estimated_usd=$${report.llm.estimated_usd.toFixed(4)}`,
    );
  }
  lines.push("");
  lines.push(pad("harness", 28) + pad("findings", 10) + pad("tokens", 12) + "known_usd");
  for (const bucket of report.waste.by_harness) {
    lines.push(
      pad(bucket.key, 28) +
        pad(String(bucket.finding_count), 10) +
        pad(String(bucket.wasted_tokens), 12) +
        formatUsd(bucket.cost.known_usd),
    );
  }
  lines.push("");
  lines.push(pad("model", 28) + pad("findings", 10) + pad("tokens", 12) + "known_usd");
  for (const bucket of report.waste.by_model) {
    lines.push(
      pad(bucket.key, 28) +
        pad(String(bucket.finding_count), 10) +
        pad(String(bucket.wasted_tokens), 12) +
        formatUsd(bucket.cost.known_usd),
    );
  }
  return lines.join("\n") + "\n";
}

export function renderNdjson(report: ReportDocument): string {
  const rows: unknown[] = [
    {
      type: "summary",
      session_count: report.session_count,
      finding_count: report.finding_count,
      cluster_count: report.cluster_count,
      waste: report.waste.totals,
      price_table_version: report.waste.price_table_version,
      ...(report.llm ? { llm: report.llm } : {}),
    },
    ...report.waste.by_failure_mode.map((bucket) => ({ type: "waste_failure_mode", ...bucket })),
    ...report.waste.by_harness.map((bucket) => ({ type: "waste_harness", ...bucket })),
    ...report.waste.by_model.map((bucket) => ({ type: "waste_model", ...bucket })),
    ...(report.llm
      ? report.clusters.map((cluster) => ({
          type: "cluster",
          clusterId: cluster.clusterId,
          detector: cluster.detector,
          clusterKey: cluster.clusterKey,
          severity: cluster.severity,
          count: cluster.count,
          label: cluster.label,
          summary: cluster.summary,
        }))
      : []),
    ...report.findings.map((finding) => ({ type: "finding", ...finding })),
  ];
  return rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
}

function wasteTable(buckets: ReportDocument["waste"]["by_failure_mode"]): string[] {
  if (buckets.length === 0) return ["None."];
  return buckets.map(
    (bucket) =>
      `- ${bucket.key}: ${bucket.finding_count} findings, ${bucket.wasted_tokens} tokens, known ${formatUsd(bucket.cost.known_usd)} (reported ${formatUsd(bucket.cost.reported_usd)}, estimated ${formatUsd(bucket.cost.estimated_usd)}, unknown tokens ${bucket.cost.unknown_tokens})`,
  );
}

function formatUsd(value: number): string {
  return `$${value.toFixed(4)}`;
}

function pad(value: string, width: number): string {
  return value.length >= width ? `${value} ` : value + " ".repeat(width - value.length);
}
