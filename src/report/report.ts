import { clusterFindings, type FailureCluster } from "../cluster/cluster";
import { runDetectors } from "../detectors/index";
import type { Finding, NormalizedSession } from "../model/types";

export interface ReportDocument {
  generated_at: string;
  session_count: number;
  finding_count: number;
  cluster_count: number;
  clusters: FailureCluster[];
  findings: Finding[];
}

export function buildReport(sessions: NormalizedSession[], generatedAt = new Date().toISOString()): ReportDocument {
  const findings = sessions.flatMap((session) => runDetectors(session));
  const clusters = clusterFindings(findings);
  return {
    generated_at: generatedAt,
    session_count: sessions.length,
    finding_count: findings.length,
    cluster_count: clusters.length,
    clusters,
    findings,
  };
}

export function renderMarkdown(report: ReportDocument): string {
  const lines: string[] = [
    "# TraceKit failure-mode report",
    "",
    `- Sessions: ${report.session_count}`,
    `- Findings: ${report.finding_count}`,
    `- Clusters: ${report.cluster_count}`,
    "",
  ];
  if (report.clusters.length === 0) {
    lines.push("No failure modes detected.");
    return lines.join("\n") + "\n";
  }
  for (const cluster of report.clusters) {
    lines.push(`## ${cluster.detector} · ${cluster.severity} · ${cluster.count}`);
    lines.push("");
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
