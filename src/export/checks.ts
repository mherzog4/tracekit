import type { Finding, NormalizedTrajectory } from "../model/types";
import { reconstructedFiles } from "./messages";
import type { EvalCheck } from "./types";

export function checksForFailure(
  finding: Finding,
  trajectory: NormalizedTrajectory,
  recovered?: NormalizedTrajectory,
): EvalCheck[] {
  const checks: EvalCheck[] = [];
  const source = recovered ?? trajectory;
  const files = reconstructedFiles([source]);
  for (const [path, text] of [...files.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    checks.push({
      id: `file_equals:${path}`,
      kind: "file_equals",
      path,
      text,
    });
  }
  if (finding.detector === "hallucinated_path_or_tool") {
    const missing = typeof finding.details?.path === "string" ? finding.details.path : undefined;
    if (missing && !files.has(missing.replace(/\\/g, "/").replace(/^\/+/, ""))) {
      checks.push({
        id: `path_absent:${missing}`,
        kind: "path_absent",
        path: missing,
      });
    }
  }
  if (finding.detector === "verification_skip") {
    checks.push({
      id: "verification_ran",
      kind: "command_succeeds",
      command: "test -f .tracekit-verified || test -n \"$(ls -A)\"",
    });
  }
  if (checks.length === 0) {
    checks.push({
      id: "workspace_changed",
      kind: "command_succeeds",
      command: "test -n \"$(ls -A)\"",
    });
  }
  return checks;
}

export function expectedOutcome(finding: Finding | undefined, checks: EvalCheck[]): string {
  if (!finding) {
    return checks.length > 0
      ? "Replay the original task and satisfy the recorded workspace checks."
      : "Replay the original task.";
  }
  return `Recover from ${finding.detector} and complete the original task without repeating the diagnosed failure.`;
}
