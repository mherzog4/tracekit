import { runDetectors } from "../detectors/index";
import type { Finding, NormalizedSession, NormalizedTrajectory } from "../model/types";
import { dedupExamples } from "./dedup";
import { toJsonl } from "./evals";
import { messageNearText, stepsToMessages } from "./messages";
import { isFailingTrajectory, isSuccessfulTrajectory, recoveredAfterFailure, scoreTrajectory } from "./quality";
import { SFT_SCHEMA_VERSION, type ExportProvenance, type SftExample } from "./types";


export function sessionsToSftExamples(
  sessions: NormalizedSession[],
  findingsFor: (session: NormalizedSession) => Finding[] = runDetectors,
): SftExample[] {
  const rows: SftExample[] = [];
  for (const session of sessions) {
    const findings = findingsFor(session);
    for (const trajectory of session.trajectories) {
      if (!includeTrajectory(trajectory, findings, session)) continue;
      const messages = stepsToMessages(trajectory.steps);
      if (!messages.some((message) => message.role === "user") || !messages.some((message) => message.role === "assistant")) {
        continue;
      }
      rows.push({
        schema_version: SFT_SCHEMA_VERSION,
        id: `sft:${session.sessionId}:${trajectory.trajectoryId}`,
        messages,
        quality: scoreTrajectory(session, trajectory, findings),
        provenance: provenanceFor(session, trajectory),
      });
    }
  }
  return dedupExamples(rows, {
    exactKey: (row) => row.messages,
    nearText: (row) => messageNearText(row.messages),
    quality: (row) => row.quality,
    id: (row) => row.id,
  });
}

export function sessionsToSftJsonl(
  sessions: NormalizedSession[],
  findingsFor: (session: NormalizedSession) => Finding[] = runDetectors,
): string {
  return toJsonl(sessionsToSftExamples(sessions, findingsFor));
}

function includeTrajectory(
  trajectory: NormalizedTrajectory,
  findings: ReturnType<typeof runDetectors>,
  session: NormalizedSession,
): boolean {
  if (isSuccessfulTrajectory(trajectory, findings)) return true;
  if (!isFailingTrajectory(trajectory, findings)) return scoreTrajectory(session, trajectory, findings) >= 0.7;
  return recoveredAfterFailure(trajectory, findings);
}

function provenanceFor(session: NormalizedSession, trajectory: NormalizedTrajectory): ExportProvenance {
  const provenance: ExportProvenance = {
    session_id: session.sessionId,
    trajectory_id: trajectory.trajectoryId,
    harness: session.harness,
    source_path: session.sourcePath,
  };
  if (trajectory.parentTrajectoryId) provenance.parent_trajectory_id = trajectory.parentTrajectoryId;
  if (trajectory.parentReason) provenance.parent_reason = trajectory.parentReason;
  return provenance;
}
