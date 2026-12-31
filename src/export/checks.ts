import type { Finding, NormalizedTrajectory } from "../model/types";
import { reconstructedFiles, workspaceRelPath } from "./messages";
import type { EvalCheck } from "./types";

export function checksForFailure(
  finding: Finding,
  trajectory: NormalizedTrajectory,
  recovered?: NormalizedTrajectory,
  cwd?: string,
): EvalCheck[] {
  const checks: EvalCheck[] = [];
  const source = recovered ?? trajectory;
  const files = reconstructedFiles([source], cwd ?? source.cwd ?? trajectory.cwd);
  for (const [path, text] of [...files.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    checks.push({
      id: `file_equals:${path}`,
      kind: "file_equals",
      path,
      text,
    });
  }
  if (finding.detector === "verification_skip") {
    checks.push({
      id: "verification_ran",
      kind: "file_exists",
      path: ".tracekit-verified",
    });
  }
  if (finding.detector === "hallucinated_path_or_tool" && files.size > 0) {
    const missing = typeof finding.details?.path === "string" ? finding.details.path : undefined;
    const relative = missing ? workspaceRelPath(missing, cwd ?? trajectory.cwd) : undefined;
    if (relative && !files.has(relative)) {
      checks.push({
        id: `path_absent:${relative}`,
        kind: "path_absent",
        path: relative,
      });
    }
  }
  return checks;
}

export function isGradable(checks: EvalCheck[]): boolean {
  return checks.some(
    (check) =>
      check.kind === "file_equals" ||
      check.kind === "file_contains" ||
      check.kind === "file_exists" ||
      (check.kind === "command_succeeds" && Boolean(check.command) && check.command !== "true"),
  );
}

export function expectedOutcome(finding: Finding | undefined, checks: EvalCheck[]): string {
  if (!finding) {
    return checks.length > 0
      ? "Replay the original task and satisfy the recorded workspace checks."
      : "Replay the original task.";
  }
  return `Recover from ${finding.detector} and complete the original task without repeating the diagnosed failure.`;
}
