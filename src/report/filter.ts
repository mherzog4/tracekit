import type { DetectorId, Finding, HarnessName, NormalizedSession, Severity } from "../model/types";

export interface SessionFilter {
  detectors?: DetectorId[];
  severities?: Severity[];
  harnesses?: HarnessName[];
  models?: string[];
  since?: string;
  until?: string;
  onlyFailures?: boolean;
}

export interface FilteredSessions {
  sessions: NormalizedSession[];
  findingsBySession: Map<string, Finding[]>;
}

/**
 * Parent/child handling: a session is kept when any of its trajectories match
 * the harness/model/date filters. Detector, severity, and --only-failures keep
 * the whole session if any finding matches, so parent and child trajectories
 * stay together.
 */
export function filterSessions(
  sessions: NormalizedSession[],
  findingsFor: (session: NormalizedSession) => Finding[],
  filter: SessionFilter,
): FilteredSessions {
  const kept: NormalizedSession[] = [];
  const findingsBySession = new Map<string, Finding[]>();
  for (const session of sessions) {
    if (filter.harnesses && filter.harnesses.length > 0 && !filter.harnesses.includes(session.harness)) {
      continue;
    }
    if (filter.models && filter.models.length > 0) {
      const models = session.trajectories.map((trajectory) => trajectory.model).filter(Boolean) as string[];
      if (!models.some((model) => filter.models!.includes(model))) continue;
    }
    if (!inDateRange(session, filter.since, filter.until)) continue;

    let findings = findingsFor(session);
    if (filter.detectors && filter.detectors.length > 0) {
      findings = findings.filter((finding) => filter.detectors!.includes(finding.detector));
    }
    if (filter.severities && filter.severities.length > 0) {
      findings = findings.filter((finding) => filter.severities!.includes(finding.severity));
    }
    if ((filter.onlyFailures || filter.detectors?.length || filter.severities?.length) && findings.length === 0) {
      continue;
    }
    kept.push(session);
    findingsBySession.set(session.sessionId, findingsFor(session));
  }
  return { sessions: kept, findingsBySession };
}

function inDateRange(session: NormalizedSession, since?: string, until?: string): boolean {
  if (!since && !until) return true;
  const stamps = session.trajectories
    .flatMap((trajectory) => [trajectory.startTime, trajectory.endTime])
    .filter((value): value is string => Boolean(value))
    .map((value) => Date.parse(value))
    .filter((value) => Number.isFinite(value));
  if (stamps.length === 0) return true;
  const start = Math.min(...stamps);
  const end = Math.max(...stamps);
  if (since) {
    const bound = Date.parse(since);
    if (Number.isFinite(bound) && end < bound) return false;
  }
  if (until) {
    const bound = Date.parse(until);
    if (Number.isFinite(bound) && start > bound) return false;
  }
  return true;
}
