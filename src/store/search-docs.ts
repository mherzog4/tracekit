import type { Finding, NormalizedSession } from "../model/types";

export type SearchDocKind = "message" | "command" | "path" | "evidence";

export interface SearchDoc {
  sessionId: string;
  trajectoryId: string;
  kind: SearchDocKind;
  stepId: number | null;
  harness: string;
  body: string;
}

export function searchDocsForSession(session: NormalizedSession, findings: Finding[]): SearchDoc[] {
  const docs: SearchDoc[] = [];
  for (const trajectory of session.trajectories) {
    for (const step of trajectory.steps) {
      pushDoc(docs, session, trajectory.trajectoryId, "message", step.stepId, step.text);
      pushDoc(docs, session, trajectory.trajectoryId, "message", step.stepId, step.reasoning);
      pushDoc(docs, session, trajectory.trajectoryId, "message", step.stepId, step.compaction?.summary);
      pushDoc(docs, session, trajectory.trajectoryId, "message", step.stepId, step.branchSummary?.summary);
      for (const action of step.actions) {
        pushDoc(docs, session, trajectory.trajectoryId, "command", step.stepId, action.command);
        pushDoc(docs, session, trajectory.trajectoryId, "path", step.stepId, action.path);
        const argPath = action.arguments["path"] ?? action.arguments["file_path"] ?? action.arguments["file"];
        if (typeof argPath === "string") {
          pushDoc(docs, session, trajectory.trajectoryId, "path", step.stepId, argPath);
        }
      }
    }
  }
  for (const finding of findings) {
    pushDoc(docs, session, finding.trajectoryId, "evidence", finding.stepIds[0] ?? null, finding.evidence);
    pushDoc(docs, session, finding.trajectoryId, "evidence", finding.stepIds[0] ?? null, finding.clusterKey);
  }
  return docs;
}

function pushDoc(
  docs: SearchDoc[],
  session: NormalizedSession,
  trajectoryId: string,
  kind: SearchDocKind,
  stepId: number | null,
  body: string | undefined,
): void {
  const text = body?.trim();
  if (!text) return;
  docs.push({
    sessionId: session.sessionId,
    trajectoryId,
    kind,
    stepId,
    harness: session.harness,
    body: text,
  });
}

export function ftsQuery(raw: string): string {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/"/g, ""))
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return "";
  return tokens.map((token) => `"${token}"`).join(" AND ");
}
