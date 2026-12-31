import { findingId } from "../model/helpers";
import type { Detector, Finding, NormalizedAction, NormalizedSession } from "../model/types";
import {
  actionFailed,
  commandOf,
  EDIT_THRASH_MIN_EDITS,
  EDIT_THRASH_STEP_WINDOW,
  isEditAction,
  editPayload,
  isRestoreCommand,
  isRevertEdit,
  isShellAction,
  isVerificationAction,
  normalizeClusterKey,
  pathOf,
  stepTimestampMs,
} from "./pure";

const TIME_WINDOW_MS = 15 * 60 * 1000;

interface EditEvent {
  stepIndex: number;
  stepId: number;
  action: NormalizedAction;
  timeMs?: number;
}

export function detectEditThrash(session: NormalizedSession): Finding[] {
  const findings: Finding[] = [];
  for (const trajectory of session.trajectories) {
    const byPath = new Map<string, EditEvent[]>();
    const restores: Array<{ stepIndex: number; command: string }> = [];
    const failingTests: number[] = [];

    trajectory.steps.forEach((step, stepIndex) => {
      const timeMs = stepTimestampMs(step);
      for (const action of step.actions) {
        if (isEditAction(action)) {
          const path = pathOf(action);
          if (!path) continue;
          const list = byPath.get(path) ?? [];
          list.push({ stepIndex, stepId: step.stepId, action, timeMs });
          byPath.set(path, list);
        }
        if (isShellAction(action)) {
          const command = commandOf(action);
          if (command) restores.push({ stepIndex, command });
        }
        if (isVerificationAction(action) && actionFailed(action)) {
          failingTests.push(stepIndex);
        }
      }
    });

    for (const [path, edits] of byPath) {
      const window = findChurnWindow(edits, restores, failingTests, path);
      if (!window) continue;
      const clusterKey = normalizeClusterKey(path);
      findings.push({
        id: findingId("edit_thrash", trajectory.trajectoryId, window.stepIds, clusterKey),
        detector: "edit_thrash",
        severity: window.edits >= 5 ? "high" : "medium",
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepIds: window.stepIds,
        actionIds: window.actionIds,
        evidence: `File ${path} was edited ${window.edits} times in a ${EDIT_THRASH_STEP_WINDOW}-step window with ${window.reason}`,
        clusterKey,
        details: { path, edits: window.edits, reason: window.reason, window: EDIT_THRASH_STEP_WINDOW },
      });
    }
  }
  return findings;
}

function findChurnWindow(
  edits: EditEvent[],
  restores: Array<{ stepIndex: number; command: string }>,
  failingTests: number[],
  path: string,
): { edits: number; stepIds: number[]; actionIds: string[]; reason: string } | undefined {
  if (edits.length < EDIT_THRASH_MIN_EDITS) return undefined;
  let best: { edits: number; stepIds: number[]; actionIds: string[]; reason: string } | undefined;
  for (let start = 0; start < edits.length; start += 1) {
    for (let end = start + EDIT_THRASH_MIN_EDITS - 1; end < edits.length; end += 1) {
      const slice = edits.slice(start, end + 1);
      const first = slice[0]!;
      const last = slice[slice.length - 1]!;
      if (!inWindow(first, last)) break;
      const reason = churnReason(slice, restores, failingTests, path);
      if (!reason) continue;
      const candidate = {
        edits: slice.length,
        stepIds: uniqueNumbers(slice.map((item) => item.stepId)),
        actionIds: slice.map((item) => item.action.actionId),
        reason,
      };
      if (!best || candidate.edits > best.edits) best = candidate;
    }
  }
  return best;
}

function inWindow(first: EditEvent, last: EditEvent): boolean {
  if (first.timeMs !== undefined && last.timeMs !== undefined) {
    return last.timeMs - first.timeMs <= TIME_WINDOW_MS && last.stepIndex - first.stepIndex <= EDIT_THRASH_STEP_WINDOW;
  }
  return last.stepIndex - first.stepIndex <= EDIT_THRASH_STEP_WINDOW;
}

function churnReason(
  slice: EditEvent[],
  restores: Array<{ stepIndex: number; command: string }>,
  failingTests: number[],
  path: string,
): string | undefined {
  for (let i = 1; i < slice.length; i += 1) {
    if (isRevertEdit(slice[i - 1]!.action, slice[i]!.action)) return "a revert";
  }
  if (revertedToEarlierContent(slice)) return "a revert";
  const first = slice[0]!.stepIndex;
  const last = slice[slice.length - 1]!.stepIndex;
  if (restores.some((item) => item.stepIndex >= first && item.stepIndex <= last + 1 && isRestoreCommand(item.command, path))) {
    return "a restore/checkout";
  }
  if (failingTests.some((index) => index >= first && index <= last + 2)) {
    return "a failing verification command";
  }
  return undefined;
}

function revertedToEarlierContent(slice: EditEvent[]): boolean {
  const seen = new Set<string>();
  for (const event of slice) {
    const payload = editPayload(event.action);
    if (payload.before) seen.add(payload.before);
    if (payload.after && seen.has(payload.after) && payload.after !== payload.before) return true;
    if (payload.after) seen.add(payload.after);
  }
  return false;
}

function uniqueNumbers(values: number[]): number[] {
  return [...new Set(values)];
}

export const editThrashDetector: Detector = {
  id: "edit_thrash",
  detect: detectEditThrash,
};
