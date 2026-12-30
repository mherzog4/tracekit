import type { FailureCluster, FailureFinding } from "../detectors/types.ts"

export interface ReportPayload {
  schema: "tracekit.report.v1"
  generated_at: string
  summary: {
    documents: number
    trajectories: number
    findings: number
    clusters: number
    by_detector: Record<string, number>
  }
  clusters: FailureCluster[]
  findings: FailureFinding[]
}

export function buildReport(input: {
  documents: number
  trajectories: number
  findings: FailureFinding[]
  clusters: FailureCluster[]
}): ReportPayload {
  const by_detector: Record<string, number> = {}
  for (const finding of input.findings) {
    by_detector[finding.detector] = (by_detector[finding.detector] ?? 0) + 1
  }
  return {
    schema: "tracekit.report.v1",
    generated_at: new Date().toISOString(),
    summary: {
      documents: input.documents,
      trajectories: input.trajectories,
      findings: input.findings.length,
      clusters: input.clusters.length,
      by_detector,
    },
    clusters: input.clusters,
    findings: input.findings,
  }
}

export function renderMarkdown(report: ReportPayload): string {
  const lines = [
    "# TraceKit failure-mode report",
    "",
    `- Documents: ${report.summary.documents}`,
    `- Trajectories: ${report.summary.trajectories}`,
    `- Findings: ${report.summary.findings}`,
    `- Clusters: ${report.summary.clusters}`,
    "",
  ]
  if (report.clusters.length === 0) {
    lines.push("No failure modes detected.")
    return lines.join("\n") + "\n"
  }
  lines.push("## Clusters", "")
  for (const cluster of report.clusters) {
    lines.push(`### ${cluster.detector} · ${cluster.severity} · n=${cluster.count}`)
    lines.push("")
    lines.push(`- Key: \`${cluster.cluster_key}\``)
    lines.push(`- Trajectories: ${cluster.trajectory_ids.join(", ")}`)
    for (const finding of cluster.findings) {
      lines.push(`- ${finding.trajectory_id} steps [${finding.step_ids.join(", ")}]: ${finding.evidence}`)
    }
    lines.push("")
  }
  return lines.join("\n")
}
