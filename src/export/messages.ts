import { isEditAction } from "../model/helpers";
import type { NormalizedAction, NormalizedSession, NormalizedStep, NormalizedTrajectory } from "../model/types";
import type { ExportMessage, ExportToolCall } from "./types";

export function rootTrajectory(session: NormalizedSession): NormalizedTrajectory | undefined {
  return session.trajectories.find((trajectory) => !trajectory.parentTrajectoryId) ?? session.trajectories[0];
}

export function firstUserText(trajectory: NormalizedTrajectory | undefined): string {
  return trajectory?.steps.find((step) => step.source === "user")?.text ?? "";
}

export function trajectoryById(
  session: NormalizedSession,
  trajectoryId: string,
): NormalizedTrajectory | undefined {
  return session.trajectories.find((trajectory) => trajectory.trajectoryId === trajectoryId);
}

export function stepsToMessages(steps: NormalizedStep[]): ExportMessage[] {
  const messages: ExportMessage[] = [];
  for (const step of steps) {
    if (step.source === "user") {
      messages.push({ role: "user", content: step.text, step_id: step.stepId });
      continue;
    }
    if (step.source === "system") {
      messages.push({ role: "system", content: step.text, step_id: step.stepId });
      continue;
    }
    const toolCalls = step.actions.map(toToolCall);
    const assistant: ExportMessage = {
      role: "assistant",
      content: step.text,
      step_id: step.stepId,
    };
    if (toolCalls.length > 0) assistant.tool_calls = toolCalls;
    messages.push(assistant);
    for (const action of step.actions) {
      messages.push({
        role: "tool",
        content: action.outputText,
        step_id: step.stepId,
        tool_call_id: action.actionId,
        name: action.name,
        arguments: action.arguments,
      });
    }
  }
  return messages;
}

export function messageNearText(messages: ExportMessage[]): string {
  return messages
    .map((message) =>
      JSON.stringify({
        role: message.role,
        content: message.content,
        name: message.name,
        arguments: message.arguments,
        tool_calls: message.tool_calls,
      }),
    )
    .join("\n");
}

export function prefixSteps(trajectory: NormalizedTrajectory, untilStepId: number): NormalizedStep[] {
  return trajectory.steps.filter((step) => step.stepId < untilStepId);
}

export function stepsFrom(trajectory: NormalizedTrajectory, fromStepId: number): NormalizedStep[] {
  return trajectory.steps.filter((step) => step.stepId >= fromStepId);
}

export function sharedPrefixLength(left: NormalizedStep[], right: NormalizedStep[]): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && stepFingerprint(left[index]!) === stepFingerprint(right[index]!)) {
    index += 1;
  }
  return index;
}

export function collectHints(trajectory: NormalizedTrajectory): {
  files_read: string[];
  files_written: string[];
  commands: string[];
  missing_paths: string[];
} {
  const filesRead = new Set<string>();
  const filesWritten = new Set<string>();
  const commands = new Set<string>();
  const missing = new Set<string>();
  for (const step of trajectory.steps) {
    for (const action of step.actions) {
      if (action.command) commands.add(action.command);
      if (action.path) {
        if (isEditAction(action)) filesWritten.add(action.path);
        else filesRead.add(action.path);
      }
      if (action.errored && action.path && /enoent|no such file|not found/i.test(action.outputText)) {
        missing.add(action.path);
      }
    }
  }
  return {
    files_read: [...filesRead].sort(),
    files_written: [...filesWritten].sort(),
    commands: [...commands].sort(),
    missing_paths: [...missing].sort(),
  };
}

export function reconstructedFiles(trajectories: NormalizedTrajectory[], cwd?: string): Map<string, string> {
  const files = new Map<string, string>();
  const complete = new Set<string>();
  for (const trajectory of trajectories) {
    const root = cwd ?? trajectory.cwd;
    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        applyWrite(files, complete, action, root);
      }
    }
  }
  return new Map([...files.entries()].filter(([path]) => complete.has(path)));
}

export function workspaceRelPath(path: string, cwd?: string): string | undefined {
  let normalized = path.replace(/\\/g, "/");
  if (cwd) {
    const root = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
    if (normalized === root) return undefined;
    if (normalized.startsWith(`${root}/`)) normalized = normalized.slice(root.length + 1);
  }
  normalized = normalized.replace(/^\.\//, "").replace(/^\/+/, "");
  if (!normalized) return undefined;
  const parts = normalized.split("/");
  if (parts.some((part) => part === ".." || part === "" || part === ".")) return undefined;
  return normalized;
}

export function normalizeRelPath(path: string, cwd?: string): string {
  return workspaceRelPath(path, cwd) ?? path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function applyWrite(
  files: Map<string, string>,
  complete: Set<string>,
  action: NormalizedAction,
  cwd?: string,
): void {
  if (!isEditAction(action) || action.errored || !action.path) return;
  const path = workspaceRelPath(action.path, cwd);
  if (!path) return;
  const whole = wholeFileContents(action);
  if (whole !== undefined) {
    files.set(path, whole);
    complete.add(path);
    return;
  }
  const replacement = editReplacement(action);
  if (!replacement) {
    complete.delete(path);
    return;
  }
  const current = files.get(path);
  if (current === undefined || !complete.has(path) || !current.includes(replacement.oldText)) {
    complete.delete(path);
    return;
  }
  files.set(path, current.replace(replacement.oldText, replacement.newText));
}

function wholeFileContents(action: NormalizedAction): string | undefined {
  const name = action.name.toLowerCase();
  const args = action.arguments;
  if (typeof args.content === "string") return args.content;
  if (typeof args.contents === "string") return args.contents;
  if ((name === "write" || name === "create") && typeof args.text === "string") return args.text;
  return undefined;
}

function editReplacement(action: NormalizedAction): { oldText: string; newText: string } | undefined {
  const args = action.arguments;
  const oldText = firstString(args, ["old_string", "oldString", "old_str", "before"]);
  const newText = firstString(args, ["new_string", "newString", "new_str", "after"]);
  if (oldText === undefined || newText === undefined) return undefined;
  return { oldText, newText };
}

function firstString(args: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string") return value;
  }
  return undefined;
}

function toToolCall(action: NormalizedAction): ExportToolCall {
  return {
    id: action.actionId,
    name: action.name,
    arguments: action.arguments,
  };
}

function stepFingerprint(step: NormalizedStep): string {
  return JSON.stringify({
    source: step.source,
    text: step.text,
    actions: step.actions.map((action) => ({
      name: action.name,
      arguments: action.arguments,
      outputText: action.outputText,
      errored: action.errored,
    })),
  });
}
