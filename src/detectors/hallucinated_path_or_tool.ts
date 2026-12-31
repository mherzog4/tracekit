import { findingId } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";
import { actionFailed, normalizeClusterKey, pathOf } from "./pure";

const MISSING_PATH =
  /enoent|no such file or directory|cannot find (?:the )?(?:file|path|module)|file not found|file does not exist|path does not exist|is not recognized as an internal or external command|command not found/i;
const UNKNOWN_TOOL = /unknown tool|no such tool|tool [^\n]{0,40} not found|is not a valid tool|unrecognized tool/i;

export function detectHallucinatedPathOrTool(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        if (!actionFailed(action)) continue;
        const output = action.outputText ?? "";
        const missingPath = MISSING_PATH.test(output);
        const unknownTool = UNKNOWN_TOOL.test(output) || UNKNOWN_TOOL.test(action.name);
        if (!missingPath && !unknownTool) continue;
        const rawKey = pathOf(action) ?? action.name;
        const clusterKey = normalizeClusterKey(rawKey);
        findings.push({
          id: findingId("hallucinated_path_or_tool", trajectory.trajectoryId, [step.stepId], clusterKey),
          detector: "hallucinated_path_or_tool",
          severity: unknownTool ? "high" : "medium",
          sessionId: session.sessionId,
          trajectoryId: trajectory.trajectoryId,
          stepIds: [step.stepId],
          actionIds: [action.actionId],
          evidence: `Tool ${action.name} failed with missing path or unknown tool: ${trim(output)}`,
          clusterKey,
          details: { tool: action.name, path: pathOf(action), missingPath, unknownTool },
        });
      }
    }
  }
  return findings;
}

function trim(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 180);
}

export const hallucinatedPathOrToolDetector: Detector = {
  id: "hallucinated_path_or_tool",
  detect: detectHallucinatedPathOrTool,
};
