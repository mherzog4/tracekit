import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { NormalizedAction, NormalizedSession, NormalizedStep, NormalizedTrajectory } from "../src/model/types";

export const FIXTURES = join(import.meta.dir, "fixtures");

export async function readFixture(...parts: string[]): Promise<string> {
  return readFile(join(FIXTURES, ...parts), "utf8");
}

export function makeSession(partial?: Partial<NormalizedSession> & { steps?: NormalizedStep[] }): NormalizedSession {
  const trajectory: NormalizedTrajectory = {
    trajectoryId: "traj-1",
    sessionId: "sess-1",
    harness: "claude-code",
    steps: partial?.steps ?? [],
    status: "completed",
    sourcePath: "memory",
  };
  return {
    sessionId: "sess-1",
    harness: "claude-code",
    sourcePath: "memory",
    trajectories: [trajectory],
    ...partial,
    trajectories: partial?.trajectories ?? [trajectory],
  };
}

export function step(
  stepId: number,
  source: NormalizedStep["source"],
  text: string,
  actions: NormalizedAction[] = [],
  extra: Partial<NormalizedStep> = {},
): NormalizedStep {
  return { stepId, source, text, actions, ...extra };
}

export function action(
  actionId: string,
  name: string,
  args: Record<string, unknown>,
  extra: Partial<NormalizedAction> = {},
): NormalizedAction {
  return {
    actionId,
    name,
    arguments: args,
    outputText: extra.outputText ?? "",
    errored: extra.errored ?? false,
    command: extra.command ?? (typeof args["command"] === "string" ? args["command"] : typeof args["cmd"] === "string" ? args["cmd"] : undefined),
    path: extra.path ?? (typeof args["path"] === "string" ? args["path"] : undefined),
    canonicalType: extra.canonicalType,
    exitCode: extra.exitCode,
    childTrajectoryId: extra.childTrajectoryId,
  };
}
