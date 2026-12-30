import { findingId } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";

const HALLUCINATION =
  /no such file|enoent|not found|unknown tool|command not found|does not exist|cannot find|no such file or directory|is not recognized/i;

export function detectHallucinatedPathOrTool(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        if (!action.errored && !HALLUCINATION.test(action.outputText)) continue;
        if (!HALLUCINATION.test(action.outputText) && !HALLUCINATION.test(action.name)) continue;
        const key = action.path ?? action.name;
        findings.push({
          id: findingId("hallucinated_path_or_tool", trajectory.trajectoryId, [step.stepId], key),
          detector: "hallucinated_path_or_tool",
          severity: "medium",
          sessionId: session.sessionId,
          trajectoryId: trajectory.trajectoryId,
          stepIds: [step.stepId],
          actionIds: [action.actionId],
          evidence: `Tool ${action.name} failed with missing path or unknown tool: ${trim(action.outputText)}`,
          clusterKey: key,
          details: { tool: action.name, path: action.path },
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
