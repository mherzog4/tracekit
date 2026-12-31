import { normalizeClusterKey } from "../detectors/pure";
import type { DetectorId, Finding, Severity } from "../model/types";

export interface FailureCluster {
  clusterId: string;
  detector: DetectorId;
  clusterKey: string;
  severity: Severity;
  count: number;
  sessionIds: string[];
  trajectoryIds: string[];
  findings: Finding[];
  /** Present only after the opt-in `--name-clusters` pass. Never used for grouping. */
  label?: string;
  summary?: string;
}

const SEVERITY_RANK: Record<Severity, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export function clusterFindings(findings: Finding[]): FailureCluster[] {
  const groups = new Map<string, Finding[]>();
  for (const finding of findings) {
    const key = `${finding.detector}::${normalizeClusterKey(finding.clusterKey)}`;
    const list = groups.get(key) ?? [];
    list.push(finding);
    groups.set(key, list);
  }
  const clusters: FailureCluster[] = [];
  for (const [key, group] of groups) {
    const first = group[0]!;
    const severity = group.reduce(
      (best, finding) => (SEVERITY_RANK[finding.severity] > SEVERITY_RANK[best] ? finding.severity : best),
      first.severity,
    );
    clusters.push({
      clusterId: key,
      detector: first.detector,
      clusterKey: normalizeClusterKey(first.clusterKey),
      severity,
      count: group.length,
      sessionIds: unique(group.map((finding) => finding.sessionId)),
      trajectoryIds: unique(group.map((finding) => finding.trajectoryId)),
      findings: group,
    });
  }
  clusters.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.count - a.count);
  return clusters;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
