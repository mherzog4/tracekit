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
  for (const key of [
    "path",
    "file_path",
    "filePath",
    "target",
    "target_file",
    "targetFile",
    "relative_workspace_path",
    "filename",
  ]) {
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
    name === "run_terminal_cmd" ||
    name === "exec" ||
    name === "execute" ||
    name === "run_command"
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
    name === "search_replace" ||
    name === "edit_file" ||
    name === "notebookedit"
  );
}

const VERIFICATION_RUNNERS = new Set([
  "pytest",
  "py.test",
  "vitest",
  "jest",
  "mocha",
  "eslint",
  "ruff",
  "mypy",
  "pyright",
  "tsc",
  "typecheck",
]);
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const PACKAGE_WRAPPERS = new Set(["npx", "bunx", "uvx"]);
const COMMAND_PREFIXES = new Set(["sudo", "command", "time", "env"]);
const VERIFICATION_SCRIPTS = /^(?:test|lint|typecheck|check|tsc)(?::[\w.-]+)?$/i;

export function isVerificationCommand(command: string): boolean {
  return splitShellSegments(command).some(segmentIsVerification);
}

function splitShellSegments(command: string): string[] {
  return command
    .split(/(?:&&|\|\||[;|])/)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function segmentIsVerification(segment: string): boolean {
  const tokens = tokenizeShell(segment);
  while (tokens[0] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift();
  while (tokens[0] && COMMAND_PREFIXES.has(tokens[0].toLowerCase())) tokens.shift();
  if (tokens[0] && PACKAGE_WRAPPERS.has(tokens[0].toLowerCase())) tokens.shift();
  const cmd = tokens[0]?.toLowerCase();
  if (!cmd) return false;
  if (VERIFICATION_RUNNERS.has(cmd)) return true;
  if (cmd === "biome" && tokens[1]?.toLowerCase() === "check") return true;
  if (PACKAGE_MANAGERS.has(cmd)) {
    const second = tokens[1]?.toLowerCase();
    if (second === "test") return true;
    if (second === "run" && tokens[2] && VERIFICATION_SCRIPTS.test(tokens[2])) return true;
    if ((cmd === "yarn" || cmd === "pnpm") && second && VERIFICATION_SCRIPTS.test(second)) return true;
  }
  if ((cmd === "cargo" || cmd === "go" || cmd === "mvn") && tokens[1]?.toLowerCase() === "test") return true;
  if ((cmd === "gradle" || cmd === "gradlew" || cmd === "./gradlew") && tokens[1]?.toLowerCase() === "test") {
    return true;
  }
  if ((cmd === "python" || cmd === "python3") && tokens[1] === "-m" && tokens[2]?.toLowerCase() === "pytest") {
    return true;
  }
  if ((cmd === "make" || cmd === "just") && tokens[1]?.toLowerCase() === "test") return true;
  return false;
}

function tokenizeShell(segment: string): string[] {
  return (segment.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []).map((token) => token.replace(/^['"]|['"]$/g, ""));
}

export function tokenTotal(step: NormalizedStep): number {
  const metrics = step.metrics;
  if (!metrics) return 0;
  return (metrics.inputTokens ?? 0) + (metrics.outputTokens ?? 0);
}
