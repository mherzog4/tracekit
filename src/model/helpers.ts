import type {
  Finding,
  NormalizedAction,
  NormalizedSession,
  NormalizedStep,
  NormalizedTrajectory,
} from "./types";

export function allTrajectories(session: NormalizedSession): NormalizedTrajectory[] {
  return session.trajectories;
}

export function allSteps(session: NormalizedSession): Array<{
  trajectory: NormalizedTrajectory;
  step: NormalizedStep;
}> {
  const out: Array<{ trajectory: NormalizedTrajectory; step: NormalizedStep }> = [];
  for (const trajectory of session.trajectories) {
    for (const step of trajectory.steps) {
      out.push({ trajectory, step });
    }
  }
  return out;
}

export function allActions(session: NormalizedSession): Array<{
  trajectory: NormalizedTrajectory;
  step: NormalizedStep;
  action: NormalizedAction;
}> {
  const out: Array<{
    trajectory: NormalizedTrajectory;
    step: NormalizedStep;
    action: NormalizedAction;
  }> = [];
  for (const trajectory of session.trajectories) {
    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        out.push({ trajectory, step, action });
      }
    }
  }
  return out;
}

export function findingId(
  detector: Finding["detector"],
  trajectoryId: string,
  stepIds: number[],
  clusterKey: string,
): string {
  return `${detector}:${trajectoryId}:${stepIds.join(",")}:${clusterKey}`;
}

export function normalizeCommand(command: string): string {
  return command.replace(/\s+/g, " ").trim().toLowerCase();
}

export function actionPath(action: NormalizedAction): string | undefined {
  if (action.path && action.path.length > 0) return action.path;
  const args = action.arguments;
  for (const key of ["path", "file_path", "filePath", "target", "filename"]) {
    const value = args[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

export function actionCommand(action: NormalizedAction): string | undefined {
  if (action.command && action.command.length > 0) return action.command;
  const args = action.arguments;
  for (const key of ["command", "cmd", "script"]) {
    const value = args[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

export function isShellAction(action: NormalizedAction): boolean {
  if (action.canonicalType === "shell_command") return true;
  const name = action.name.toLowerCase();
  return (
    name === "bash" ||
    name === "shell" ||
    name === "exec_command" ||
    name === "local_shell_call" ||
    name === "run_terminal_cmd"
  );
}

export function isEditAction(action: NormalizedAction): boolean {
  if (action.canonicalType === "file_write") return true;
  const name = action.name.toLowerCase();
  return (
    name === "edit" ||
    name === "write" ||
    name === "multiedit" ||
    name === "apply_patch" ||
    name === "strreplace" ||
    name === "str_replace" ||
    name === "notebookedit"
  );
}

export function isVerificationCommand(command: string): boolean {
  const normalized = command.replace(/\s+/g, " ").trim();
  if (!normalized) return false;
  return /(?:^|[;&|]\s*|\s)(?:(?:npx|pnpm|yarn|bunx|uvx)\s+)?(?:pytest|py\.test|vitest|jest|mocha|eslint|ruff|mypy|pyright|biome(?:\s+check)?|tsc|typecheck|cargo\s+test|go\s+test|mvn\s+test|gradle(?:w)?\s+test|npm\s+test|pnpm\s+test|yarn\s+test|bun\s+test|python(?:3)?\s+-m\s+pytest|make\s+test|just\s+test)(?:\s|$)/i.test(
    normalized,
  );
}

export function tokenTotal(step: NormalizedStep): number {
  const metrics = step.metrics;
  if (!metrics) return 0;
  return (metrics.inputTokens ?? 0) + (metrics.outputTokens ?? 0);
}
