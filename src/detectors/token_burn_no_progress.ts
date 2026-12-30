import { findingId, isEditAction, tokenTotal } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";

const TOKEN_THRESHOLD = 20_000;

export function detectTokenBurnNoProgress(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    let tokens = 0;
    let successfulEdits = 0;
    const agentTexts: string[] = [];
    const stepIds: number[] = [];
    for (const step of trajectory.steps) {
      tokens += tokenTotal(step);
      if (step.source === "agent") {
        stepIds.push(step.stepId);
        if (step.text) agentTexts.push(step.text);
      }
      for (const action of step.actions) {
        if (isEditAction(action) && !action.errored) successfulEdits += 1;
      }
    }
    const repeated = repeatedAgentText(agentTexts);
    if (tokens >= TOKEN_THRESHOLD && successfulEdits === 0) {
      findings.push({
        id: findingId("token_burn_no_progress", trajectory.trajectoryId, stepIds, "no-edits"),
        detector: "token_burn_no_progress",
        severity: tokens >= 50_000 ? "high" : "medium",
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepIds,
        evidence: `Burned ${tokens} tokens with no successful file edits`,
        clusterKey: "no-edits",
        details: { tokens, successfulEdits },
      });
    } else if (tokens >= TOKEN_THRESHOLD && repeated >= 3) {
      findings.push({
        id: findingId("token_burn_no_progress", trajectory.trajectoryId, stepIds, "repeated-agent-text"),
        detector: "token_burn_no_progress",
        severity: "medium",
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepIds,
        evidence: `Burned ${tokens} tokens while repeating similar agent messages`,
        clusterKey: "repeated-agent-text",
        details: { tokens, repeated },
      });
    }
  }
  return findings;
}

function repeatedAgentText(texts: string[]): number {
  const counts = new Map<string, number>();
  let max = 0;
  for (const text of texts) {
    const key = text.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 80);
    if (!key) continue;
    const next = (counts.get(key) ?? 0) + 1;
    counts.set(key, next);
    if (next > max) max = next;
  }
  return max;
}

export const tokenBurnNoProgressDetector: Detector = {
  id: "token_burn_no_progress",
  detect: detectTokenBurnNoProgress,
};
