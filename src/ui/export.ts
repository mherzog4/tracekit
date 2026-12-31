import { sessionsToEvalCases, toJsonl } from "../export/evals";
import { validateEvalJsonl } from "../export/schema";
import type { EvalCase } from "../export/types";
import type { Finding, NormalizedSession } from "../model/types";
import { redactJsonl, scanJsonl } from "../redact/redact";
import type { FailureCluster } from "../cluster/cluster";

export interface ClusterEvalExport {
  jsonl: string;
  cases: EvalCase[];
  redacted: boolean;
  cluster_ids: string[];
  case_count: number;
}

export function exportClustersAsEvalCases(
  sessions: NormalizedSession[],
  clusters: FailureCluster[],
  findingsFor: (session: NormalizedSession) => Finding[],
  options: { redact?: boolean } = {},
): ClusterEvalExport {
  const selected = new Set(clusters.map((cluster) => cluster.clusterId));
  const findingIds = new Set(clusters.flatMap((cluster) => cluster.findings.map((finding) => finding.id)));
  const sessionIds = new Set(clusters.flatMap((cluster) => cluster.sessionIds));
  const scoped = sessions.filter((session) => sessionIds.has(session.sessionId));
  const cases = sessionsToEvalCases(scoped, (session) =>
    findingsFor(session).filter((finding) => findingIds.has(finding.id)),
  ).filter((row) => row.kind === "failure");
  let jsonl = toJsonl(cases);
  const redact = options.redact !== false;
  if (redact) jsonl = redactJsonl(jsonl).text;
  const validated = validateEvalJsonl(jsonl);
  if (!validated.ok) {
    throw new Error(`eval export failed validation: ${validated.issues[0]?.message ?? "unknown"}`);
  }
  if (redact) {
    const leaks = scanJsonl(jsonl);
    if (leaks.length > 0) {
      throw new Error(`eval export still contains sensitive data at ${leaks[0]?.path ?? "$"}`);
    }
  }
  return {
    jsonl,
    cases: jsonl
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as EvalCase),
    redacted: redact,
    cluster_ids: [...selected],
    case_count: cases.length,
  };
}
