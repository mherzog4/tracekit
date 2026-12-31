import type { NormalizedAction, NormalizedSession, NormalizedStep, NormalizedTrajectory } from "../model/types";
import type { CanonicalAction } from "./canonical";

export interface PreservedContentPart {
  type?: string;
  text?: string;
  reasoning?: Record<string, unknown>;
  data?: Record<string, unknown>;
  source?: Record<string, unknown>;
  action_id?: string;
  modified_fields?: Record<string, unknown>;
  extensions?: Record<string, unknown>;
}

export interface PreservedAction {
  raw: Record<string, unknown>;
  canonical?: CanonicalAction;
  output?: PreservedContentPart[];
  end_time?: string;
  start_time?: string;
}

export interface PreservedStep {
  raw: Record<string, unknown>;
  content?: PreservedContentPart[];
  actions: Record<string, PreservedAction>;
}

export interface PreservedTrajectory {
  raw: Record<string, unknown>;
  steps: Record<number, PreservedStep>;
}

export interface PreservedSession {
  session?: Record<string, unknown>;
  trajectories: Record<string, PreservedTrajectory>;
  extensions: Array<Record<string, unknown>>;
}

const SESSION_PRESERVE = Symbol.for("tracekit.atif.preserve");

export function attachPreserve(session: NormalizedSession, preserve: PreservedSession): void {
  Object.defineProperty(session, SESSION_PRESERVE, {
    value: preserve,
    enumerable: false,
    configurable: true,
    writable: true,
  });
}

export function getPreserve(session: NormalizedSession): PreservedSession | undefined {
  return (session as NormalizedSession & { [SESSION_PRESERVE]?: PreservedSession })[SESSION_PRESERVE];
}

export function attachActionPreserve(action: NormalizedAction, preserved: PreservedAction): void {
  Object.defineProperty(action, SESSION_PRESERVE, {
    value: preserved,
    enumerable: false,
    configurable: true,
    writable: true,
  });
}

export function getActionPreserve(action: NormalizedAction): PreservedAction | undefined {
  return (action as NormalizedAction & { [SESSION_PRESERVE]?: PreservedAction })[SESSION_PRESERVE];
}

export function attachStepPreserve(step: NormalizedStep, preserved: PreservedStep): void {
  Object.defineProperty(step, SESSION_PRESERVE, {
    value: preserved,
    enumerable: false,
    configurable: true,
    writable: true,
  });
}

export function getStepPreserve(step: NormalizedStep): PreservedStep | undefined {
  return (step as NormalizedStep & { [SESSION_PRESERVE]?: PreservedStep })[SESSION_PRESERVE];
}

export function attachTrajectoryPreserve(
  trajectory: NormalizedTrajectory,
  preserved: PreservedTrajectory,
): void {
  Object.defineProperty(trajectory, SESSION_PRESERVE, {
    value: preserved,
    enumerable: false,
    configurable: true,
    writable: true,
  });
}

export function getTrajectoryPreserve(trajectory: NormalizedTrajectory): PreservedTrajectory | undefined {
  return (trajectory as NormalizedTrajectory & { [SESSION_PRESERVE]?: PreservedTrajectory })[SESSION_PRESERVE];
}
