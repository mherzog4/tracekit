import { clusterFindings } from "./cluster.ts"
import { detectContextRotPostCompaction } from "./context_rot_post_compaction.ts"
import { detectEditThrash } from "./edit_thrash.ts"
import { detectHallucinatedPathOrTool } from "./hallucinated_path_or_tool.ts"
import { detectHumanBailout } from "./human_bailout.ts"
import { detectShellRetryLoop } from "./shell_retry_loop.ts"
import { detectSubagentOrphan } from "./subagent_orphan.ts"
import { detectTokenBurnNoProgress } from "./token_burn_no_progress.ts"
import type { DetectorDocument, DetectorFn, DetectorId, FailureCluster, FailureFinding } from "./types.ts"
import { DETECTOR_IDS } from "./types.ts"
import { detectVerificationSkip } from "./verification_skip.ts"

export const DETECTORS: Record<DetectorId, DetectorFn> = {
  shell_retry_loop: detectShellRetryLoop,
  edit_thrash: detectEditThrash,
  context_rot_post_compaction: detectContextRotPostCompaction,
  hallucinated_path_or_tool: detectHallucinatedPathOrTool,
  verification_skip: detectVerificationSkip,
  token_burn_no_progress: detectTokenBurnNoProgress,
  subagent_orphan: detectSubagentOrphan,
  human_bailout: detectHumanBailout,
}

export function runDetectors(doc: DetectorDocument, only?: DetectorId[]): FailureFinding[] {
  const ids = only ?? [...DETECTOR_IDS]
  return ids.flatMap((id) => DETECTORS[id](doc))
}

export function analyzeDocument(doc: DetectorDocument, only?: DetectorId[]): {
  findings: FailureFinding[]
  clusters: FailureCluster[]
} {
  const findings = runDetectors(doc, only)
  return { findings, clusters: clusterFindings(findings) }
}

export { DETECTOR_IDS, clusterFindings }
export type { DetectorDocument, DetectorId, FailureCluster, FailureFinding }
export { documentToDetectorView } from "./view.ts"
