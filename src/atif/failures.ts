import type { ExtensionRecord } from "./types.ts"
import { TRACEKIT_FAILURES_NAMESPACE } from "./types.ts"
import type { FailureFinding } from "../detectors/types.ts"

export function findingsToExtensionRows(findings: FailureFinding[]): ExtensionRecord[] {
  return findings.map((finding, index) => ({
    type: "extension" as const,
    ...(finding.session_id ? { session_id: finding.session_id } : {}),
    trajectory_id: finding.trajectory_id,
    extension: {
      namespace: TRACEKIT_FAILURES_NAMESPACE,
      data: {
        id: `fail-${index + 1}`,
        detector: finding.detector,
        severity: finding.severity,
        step_ids: finding.step_ids,
        action_ids: finding.action_ids,
        evidence: finding.evidence,
        cluster_key: finding.cluster_key,
      },
    },
  }))
}
