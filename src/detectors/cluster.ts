import type { FailureCluster, FailureFinding, Severity } from "./types.ts"

const RANK: Record<Severity, number> = { low: 1, medium: 2, high: 3, critical: 4 }

function maxSeverity(findings: FailureFinding[]): Severity {
  return findings.reduce<Severity>((best, finding) => (RANK[finding.severity] > RANK[best] ? finding.severity : best), "low")
}

export function clusterFindings(findings: FailureFinding[]): FailureCluster[] {
  const groups = new Map<string, FailureFinding[]>()
  for (const finding of findings) {
    const key = `${finding.detector}::${finding.cluster_key}`
    const list = groups.get(key) ?? []
    list.push(finding)
    groups.set(key, list)
  }
  return [...groups.entries()]
    .map(([key, group]) => {
      const [detector, cluster_key] = key.split("::") as [FailureFinding["detector"], string]
      return {
        detector,
        cluster_key,
        severity: maxSeverity(group),
        count: group.length,
        trajectory_ids: [...new Set(group.map((finding) => finding.trajectory_id))],
        findings: group,
      }
    })
    .sort((a, b) => RANK[b.severity] - RANK[a.severity] || b.count - a.count || a.detector.localeCompare(b.detector))
}
