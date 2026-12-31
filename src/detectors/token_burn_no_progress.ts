import { findingId, tokenTotal } from "../model/helpers";
import type { Detector, Finding, NormalizedSession } from "../model/types";
import {
  actionSucceeded,
  isEditAction,
  isReadAction,
  isSearchAction,
  isVerificationAction,
  TOKEN_BURN_COST_HIGH_USD,
  TOKEN_BURN_COST_USD,
  TOKEN_BURN_HIGH,
  TOKEN_BURN_THRESHOLD,
} from "./pure";

export function detectTokenBurnNoProgress(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    let tokens = 0;
    let costUsd = 0;
    let successfulEdits = 0;
    let successfulVerifications = 0;
    const uniqueReads = new Set<string>();
    const agentTexts: string[] = [];
    const stepIds: number[] = [];
    for (const step of trajectory.steps) {
      tokens += tokenTotal(step);
      costUsd += step.metrics?.costUsd ?? 0;
      if (step.source === "agent") {
        stepIds.push(step.stepId);
        if (step.text) agentTexts.push(step.text);
      }
      for (const action of step.actions) {
        if (isEditAction(action) && actionSucceeded(action)) successfulEdits += 1;
        if (isVerificationAction(action) && actionSucceeded(action)) successfulVerifications += 1;
        if ((isReadAction(action) || isSearchAction(action)) && actionSucceeded(action)) {
          uniqueReads.add(action.path ?? action.actionId);
        }
      }
    }
    const repeated = repeatedAgentText(agentTexts);
    const investigation =
      successfulEdits === 0 &&
      uniqueReads.size >= 2 &&
      repeated < 3 &&
      (trajectory.status === "completed" ||
        trajectory.steps[trajectory.steps.length - 1]?.stopReason === "completed" ||
        trajectory.steps[trajectory.steps.length - 1]?.stopReason === "end_turn" ||
        trajectory.steps[trajectory.steps.length - 1]?.stopReason === "stop");
    const noProgress = successfulEdits === 0 && successfulVerifications === 0 && !investigation;
    const tokenHit = tokens >= TOKEN_BURN_THRESHOLD && (noProgress || repeated >= 3);
    const costHit = costUsd >= TOKEN_BURN_COST_USD && noProgress;
    if (!tokenHit && !costHit) continue;

    const clusterKey = repeated >= 3 ? "repeated-agent-text" : "no-progress";
    findings.push({
      id: findingId("token_burn_no_progress", trajectory.trajectoryId, stepIds, clusterKey),
      detector: "token_burn_no_progress",
      severity: tokens >= TOKEN_BURN_HIGH || costUsd >= TOKEN_BURN_COST_HIGH_USD ? "high" : "medium",
      sessionId: session.sessionId,
      trajectoryId: trajectory.trajectoryId,
      stepIds,
      evidence:
        clusterKey === "repeated-agent-text"
          ? `Burned ${tokens} tokens while repeating similar agent messages`
          : `Burned ${tokens} tokens${costUsd > 0 ? ` ($${costUsd.toFixed(2)})` : ""} with no successful edits or verification`,
      clusterKey,
      details: { tokens, costUsd, successfulEdits, successfulVerifications, uniqueReads: uniqueReads.size, repeated },
    });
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
