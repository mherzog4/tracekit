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
      });
    }
  }
  return messages;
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

export function writeContents(action: NormalizedAction): { path: string; text: string } | undefined {
  if (!isEditAction(action) || action.errored) return undefined;
  const path = action.path;
  if (!path) return undefined;
  const args = action.arguments;
  for (const key of ["content", "contents", "new_string", "newString", "new_str", "after", "text"]) {
    const value = args[key];
    if (typeof value === "string") return { path, text: value };
  }
  return undefined;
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

export function reconstructedFiles(trajectories: NormalizedTrajectory[]): Map<string, string> {
  const files = new Map<string, string>();
  for (const trajectory of trajectories) {
    for (const step of trajectory.steps) {
      for (const action of step.actions) {
        const written = writeContents(action);
        if (written) files.set(normalizeRelPath(written.path), written.text);
      }
    }
  }
  return files;
}

export function normalizeRelPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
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
