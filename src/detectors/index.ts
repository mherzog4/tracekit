import type { Detector, Finding, NormalizedSession } from "../model/types";
import { contextRotPostCompactionDetector } from "./context_rot_post_compaction";
import { editThrashDetector } from "./edit_thrash";
import { hallucinatedPathOrToolDetector } from "./hallucinated_path_or_tool";
import { humanBailoutDetector } from "./human_bailout";
import { shellRetryLoopDetector } from "./shell_retry_loop";
import { subagentOrphanDetector } from "./subagent_orphan";
import { tokenBurnNoProgressDetector } from "./token_burn_no_progress";
import { verificationSkipDetector } from "./verification_skip";

/** Bump when detector logic changes so stored findings are recomputed. */
export const DETECTOR_SET_VERSION = "1.0.0";

export const DETECTORS: readonly Detector[] = [
  shellRetryLoopDetector,
  editThrashDetector,
  contextRotPostCompactionDetector,
  hallucinatedPathOrToolDetector,
  verificationSkipDetector,
  tokenBurnNoProgressDetector,
  subagentOrphanDetector,
  humanBailoutDetector,
];

export function runDetectors(session: NormalizedSession): Finding[] {
  return DETECTORS.flatMap((detector) => detector.detect(session));
}

export {
  detectShellRetryLoop,
} from "./shell_retry_loop";
export { detectEditThrash } from "./edit_thrash";
export { detectContextRotPostCompaction } from "./context_rot_post_compaction";
export { detectHallucinatedPathOrTool } from "./hallucinated_path_or_tool";
export { detectVerificationSkip } from "./verification_skip";
export { detectTokenBurnNoProgress } from "./token_burn_no_progress";
export { detectSubagentOrphan } from "./subagent_orphan";
export { detectHumanBailout } from "./human_bailout";
