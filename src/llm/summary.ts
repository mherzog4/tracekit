import type { FailureCluster } from "../cluster/cluster";
import { redactText, redactValue } from "../redact/redact";
import {
  MAX_CLUSTER_KEY_CHARS,
  MAX_EVIDENCE_CHARS,
  MAX_EVIDENCE_SAMPLES,
  MAX_PAYLOAD_CHARS,
  type ClusterName,
  type ClusterSummaryPayload,
} from "./types";

export function deterministicClusterName(cluster: FailureCluster): ClusterName {
  const detector = cluster.detector.replaceAll("_", " ");
  const key = truncate(cluster.clusterKey, 48);
  const label = truncate(`${detector}: ${key}`, 80);
  const summary = truncate(
    `${cluster.count} ${cluster.severity} ${cluster.detector} finding(s) grouped by ${cluster.clusterKey}.`,
    400,
  );
  return { label, summary };
}

export function buildClusterSummary(cluster: FailureCluster): ClusterSummaryPayload {
  const redacted = redactValue({
    cluster_id: cluster.clusterId,
    detector: cluster.detector,
    cluster_key: cluster.clusterKey,
    severity: cluster.severity,
    count: cluster.count,
    session_count: cluster.sessionIds.length,
    evidence: cluster.findings.slice(0, MAX_EVIDENCE_SAMPLES).map((finding) => finding.evidence),
  });
  const payload: ClusterSummaryPayload = {
    cluster_id: truncate(String(redacted.cluster_id), MAX_CLUSTER_KEY_CHARS),
    detector: String(redacted.detector),
    cluster_key: truncate(String(redacted.cluster_key), MAX_CLUSTER_KEY_CHARS),
    severity: String(redacted.severity),
    count: cluster.count,
    session_count: cluster.sessionIds.length,
    evidence: redacted.evidence.map((item) => truncate(redactText(String(item)).text, MAX_EVIDENCE_CHARS)),
  };
  return shrinkPayload(payload);
}

export function clusterSummaryHashInput(payload: ClusterSummaryPayload): string {
  return JSON.stringify(payload);
}

function shrinkPayload(payload: ClusterSummaryPayload): ClusterSummaryPayload {
  let current = payload;
  while (JSON.stringify(current).length > MAX_PAYLOAD_CHARS && current.evidence.length > 0) {
    current = { ...current, evidence: current.evidence.slice(0, -1) };
  }
  if (JSON.stringify(current).length <= MAX_PAYLOAD_CHARS) return current;
  return {
    ...current,
    cluster_key: truncate(current.cluster_key, 80),
    evidence: [],
  };
}

function truncate(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(0, maxChars - 1))}…`;
}
