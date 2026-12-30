import { inferCanonical, type CanonicalAction } from "../atif/canonical";
import type { NormalizedAction } from "../model/types";
import { actionCommand, actionPath } from "../model/helpers";

export function fillAction(
  partial: Omit<NormalizedAction, "canonicalType" | "command" | "path"> & {
    canonicalType?: string;
    command?: string;
    path?: string;
  },
  cwd?: string,
): NormalizedAction {
  const canonical = inferCanonical(partial.name, partial.arguments, cwd);
  const action: NormalizedAction = {
    actionId: partial.actionId,
    name: partial.name,
    arguments: partial.arguments,
    outputText: partial.outputText,
    errored: partial.errored,
    canonicalType: partial.canonicalType ?? canonical?.type,
    command: partial.command ?? actionCommand({ ...partial, command: undefined, path: undefined, canonicalType: canonical?.type }),
    path: partial.path ?? actionPath({ ...partial, command: undefined, path: undefined, canonicalType: canonical?.type }),
    exitCode: partial.exitCode,
    childTrajectoryId: partial.childTrajectoryId,
  };
  if (!action.command) {
    const command = actionCommand(action);
    if (command) action.command = command;
  }
  if (!action.path) {
    const path = actionPath(action);
    if (path) action.path = path;
  }
  return action;
}

export function canonicalOverlay(
  action: NormalizedAction,
  cwd?: string,
): CanonicalAction | undefined {
  const inferred = inferCanonical(action.name, action.arguments, cwd);
  if (!inferred) return undefined;
  if (inferred.shell_command && action.exitCode !== undefined) {
    inferred.shell_command.exit_code = action.exitCode;
  }
  if (inferred.subagent && action.childTrajectoryId) {
    inferred.subagent.trajectory_id = action.childTrajectoryId;
  }
  return inferred;
}
