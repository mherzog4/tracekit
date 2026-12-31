import { runDetectors } from "../detectors/index";
import type { Finding, NormalizedSession, NormalizedStep, NormalizedTrajectory } from "../model/types";
import { dedupExamples } from "./dedup";
import { toJsonl } from "./evals";
import { firstUserText, messageNearText, sharedPrefixLength, stepsToMessages } from "./messages";
import {
  isFailingTrajectory,
  isSuccessfulTrajectory,
  recoveredAfterFailure,
  scoreDpoPair,
  scoreTrajectory,
  trajectoryFindings,
} from "./quality";
import { DPO_SCHEMA_VERSION, type DpoPair, type ExportProvenance } from "./types";

export function sessionsToDpoPairs(
  sessions: NormalizedSession[],
  minQuality = 0,
  findingsFor: (session: NormalizedSession) => Finding[] = runDetectors,
): DpoPair[] {
  const pairs: DpoPair[] = [];
  for (const session of sessions) {
    const findings = findingsFor(session);
    pairs.push(...forkPairs(session, findings));
    pairs.push(...recoveryPairs(session, findings));
  }
  const filtered = pairs.filter((pair) => pair.quality >= minQuality);
  return dedupExamples(filtered, {
    exactKey: (row) => ({ prompt: row.prompt, chosen: row.chosen, rejected: row.rejected }),
    nearText: (row) => messageNearText([...row.prompt, ...row.chosen, ...row.rejected]),
    quality: (row) => row.quality,
    id: (row) => row.id,
  });
}

export function sessionsToDpoJsonl(
  sessions: NormalizedSession[],
  minQuality = 0,
  findingsFor: (session: NormalizedSession) => Finding[] = runDetectors,
): string {
  return toJsonl(sessionsToDpoPairs(sessions, minQuality, findingsFor));
}

function forkPairs(session: NormalizedSession, findings: Finding[]): DpoPair[] {
  const pairs: DpoPair[] = [];
  const forks = session.trajectories.filter((trajectory) => trajectory.parentReason === "fork" && trajectory.parentTrajectoryId);
  for (const fork of forks) {
    const parent = session.trajectories.find((trajectory) => trajectory.trajectoryId === fork.parentTrajectoryId);
    if (!parent) continue;
    const prefixLen = fork.parentStepId
      ? parent.steps.filter((step) => step.stepId <= fork.parentStepId!).length
      : sharedPrefixLength(parent.steps, fork.steps);
    const parentContinuation = parent.steps.slice(prefixLen);
    const forkContinuation = fork.parentStepsExcluded ? fork.steps : fork.steps.slice(prefixLen);
    if (parentContinuation.length === 0 || forkContinuation.length === 0) continue;
    const parentFailed = isFailingTrajectory(parent, findings);
    const forkFailed = isFailingTrajectory(fork, findings);
    const parentOk = isSuccessfulTrajectory(parent, findings) || (!parentFailed && scoreTrajectory(session, parent, findings) >= 0.55);
    const forkOk = isSuccessfulTrajectory(fork, findings) || (!forkFailed && scoreTrajectory(session, fork, findings) >= 0.55);
    let chosen: NormalizedTrajectory | undefined;
    let rejected: NormalizedTrajectory | undefined;
    let chosenSteps: NormalizedStep[] = [];
    let rejectedSteps: NormalizedStep[] = [];
    if (forkOk && parentFailed) {
      chosen = fork;
      rejected = parent;
      chosenSteps = forkContinuation;
      rejectedSteps = parentContinuation;
    } else if (parentOk && forkFailed) {
      chosen = parent;
      rejected = fork;
      chosenSteps = parentContinuation;
      rejectedSteps = forkContinuation;
    } else {
      continue;
    }
    const promptSteps = parent.steps.slice(0, Math.max(prefixLen, 1));
    pairs.push(
      buildPair({
        session,
        findings,
        promptSteps: promptSteps.length > 0 ? promptSteps : parent.steps.filter((step) => step.source === "user").slice(0, 1),
        chosen,
        rejected,
        chosenSteps,
        rejectedSteps,
        kind: "fork",
      }),
    );
  }
  return pairs;
}

function recoveryPairs(session: NormalizedSession, findings: Finding[]): DpoPair[] {
  const pairs: DpoPair[] = [];
  for (const trajectory of session.trajectories) {
    const local = trajectoryFindings(findings, trajectory.trajectoryId);
    if (local.length === 0) continue;
    if (!recoveredAfterFailure(trajectory, findings)) continue;
    const firstFailure = Math.min(...local.flatMap((finding) => finding.stepIds));
    const lastFailure = Math.max(...local.flatMap((finding) => finding.stepIds));
    const promptSteps = trajectory.steps.filter((step) => step.stepId < firstFailure);
    const rejectedSteps = trajectory.steps.filter((step) => step.stepId >= firstFailure && step.stepId <= lastFailure);
    const chosenSteps = trajectory.steps.filter((step) => step.stepId >= firstFailure);
    if (promptSteps.length === 0 || rejectedSteps.length === 0 || chosenSteps.length === 0) continue;
    pairs.push(
      buildPair({
        session,
        findings,
        promptSteps,
        chosen: trajectory,
        rejected: trajectory,
        chosenSteps,
        rejectedSteps,
        kind: "recovery",
      }),
    );
  }
  return pairs;
}

function buildPair(input: {
  session: NormalizedSession;
  findings: Finding[];
  promptSteps: NormalizedStep[];
  chosen: NormalizedTrajectory;
  rejected: NormalizedTrajectory;
  chosenSteps: NormalizedStep[];
  rejectedSteps: NormalizedStep[];
  kind: "fork" | "recovery";
}): DpoPair {
  const chosenScore = scoreTrajectory(input.session, input.chosen, input.findings);
  const rejectedScore = scoreTrajectory(input.session, input.rejected, input.findings);
  const chosenLocal = trajectoryFindings(input.findings, input.chosen.trajectoryId);
  const rejectedLocal = trajectoryFindings(input.findings, input.rejected.trajectoryId);
  const prompt = stepsToMessages(input.promptSteps);
  const chosen = stepsToMessages(input.chosenSteps);
  const rejected = stepsToMessages(input.rejectedSteps);
  const quality = scoreDpoPair({
    chosenScore,
    rejectedScore: input.kind === "recovery" ? Math.min(rejectedScore, 0.45) : rejectedScore,
    chosenClean: !chosenLocal.some((finding) => finding.severity === "high" || finding.severity === "critical"),
    rejectedFailed: rejectedLocal.length > 0 || input.rejected.status === "cancelled" || input.kind === "recovery",
    sharedContext: prompt.some((message) => message.role === "user") || firstUserText(input.chosen).length > 0,
    nonempty: chosen.length > 0 && rejected.length > 0,
    structuredProvenance: true,
  });
  const provenance: ExportProvenance = {
    session_id: input.session.sessionId,
    trajectory_id: input.chosen.trajectoryId,
    harness: input.session.harness,
    source_path: input.session.sourcePath,
    chosen_trajectory_id: input.chosen.trajectoryId,
    rejected_trajectory_id: input.rejected.trajectoryId,
  };
  if (input.chosen.parentTrajectoryId) provenance.parent_trajectory_id = input.chosen.parentTrajectoryId;
  if (input.chosen.parentReason) provenance.parent_reason = input.chosen.parentReason;
  return {
    schema_version: DPO_SCHEMA_VERSION,
    id: `dpo:${input.session.sessionId}:${input.kind}:${input.rejected.trajectoryId}:${input.chosen.trajectoryId}`,
    prompt,
    chosen,
    rejected,
    quality,
    provenance,
  };
}
