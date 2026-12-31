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
  const identity = scrubClusterIdentity(cluster);
  const redacted = redactValue({
    cluster_id: identity.clusterId,
    detector: cluster.detector,
    cluster_key: identity.clusterKey,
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

function scrubClusterIdentity(cluster: FailureCluster): { clusterId: string; clusterKey: string } {
  let clusterId = cluster.clusterId;
  let clusterKey = cluster.clusterKey;
  for (const finding of cluster.findings) {
    const path = typeof finding.details?.["path"] === "string" ? finding.details["path"] : undefined;
    if (!path) continue;
    const redactedPath = redactText(path).text;
    if (redactedPath === path) continue;
    const username = homeUsername(path);
    if (!username) continue;
    clusterId = replacePathSegment(clusterId, username);
    clusterKey = replacePathSegment(clusterKey, username);
  }
  return {
    clusterId: redactText(clusterId).text,
    clusterKey: redactText(clusterKey).text,
  };
}

function homeUsername(path: string): string | undefined {
  const normalized = path.replace(/\\/g, "/");
  const match =
    /(?:^|\/)(?:home|Users)\/([^/]+)/i.exec(normalized) ??
    /\/mnt\/[A-Za-z]\/Users\/([^/]+)/i.exec(normalized);
  const username = match?.[1];
  if (!username || username === "[REDACTED_USER]") return undefined;
  return username;
}

function replacePathSegment(value: string, username: string): string {
  const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return value.replace(new RegExp(`(^|[^A-Za-z0-9._-])${escaped}(?=$|[^A-Za-z0-9._-])`, "gi"), `$1[REDACTED_USER]`);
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
