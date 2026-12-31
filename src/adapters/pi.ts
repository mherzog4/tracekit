import type {
  Metrics,
  NormalizedSession,
  NormalizedStep,
  NormalizedTrajectory,
  SessionDiagnostics,
} from "../model/types";
import { fillAction } from "./canonical-fill";
import { asArray, asBoolean, asNumber, asRecord, asString, parseJsonl } from "./jsonl";

export interface PiParseInput {
  path: string;
  text: string;
}

interface PiEntry {
  type: string;
  id?: string;
  parentId?: string | null;
  timestamp?: string;
  message?: Record<string, unknown>;
  summary?: string;
  fromId?: string;
  usage?: Record<string, unknown>;
  tokensBefore?: number;
  firstKeptEntryId?: string;
  cwd?: string;
  version?: number;
  parentSession?: string;
  modelId?: string;
}

/**
 * Supported pi session trees:
 * - v2: `id`/`parentId` tree; `hookMessage` role is accepted as a custom/system message
 * - v3: same tree; `custom` replaces `hookMessage`
 * v1 linear files are parsed best-effort after synthesizing ids, with an ingest warning.
 */
export function parsePiSession(input: PiParseInput): NormalizedSession {
  const parsed = parseJsonl(input.text, { tolerateTornFinalLine: true });
  const records = parsed.records.map(asRecord).filter(Boolean) as Record<string, unknown>[];
  const header = records.find((record) => asString(record["type"]) === "session");
  const sessionId = asString(header?.["id"]) ?? basenameId(input.path);
  const cwd = asString(header?.["cwd"]);
  const version = asNumber(header?.["version"]) ?? (header?.["version"] === undefined ? 1 : undefined);
  const parentSession = asString(header?.["parentSession"]);

  const diagnostics: SessionDiagnostics = {
    tornFinalLine: parsed.tornFinalLine,
    skippedBlank: parsed.skippedBlank,
    skippedMalformed: parsed.skippedMalformed,
    warnings: [],
  };
  if (parsed.tornFinalLine) diagnostics.warnings.push(`torn final line in ${input.path}`);
  if (parsed.skippedMalformed > 0) {
    diagnostics.warnings.push(`${parsed.skippedMalformed} malformed line(s) skipped in ${input.path}`);
  }
  if (version !== 2 && version !== 3) {
    diagnostics.warnings.push(
      `unsupported pi session version ${String(header?.["version"] ?? "missing")} in ${input.path}; parsed best-effort`,
    );
  }

  const rawEntries = records.filter((record) => asString(record["type"]) !== "session");
  const entries: PiEntry[] = [];
  rawEntries.forEach((record, index) => {
    const entry = record as unknown as PiEntry;
    if (typeof entry.id !== "string" || entry.id.length === 0) {
      if (version === 1 || version === undefined) {
        entry.id = `v1-${index + 1}`;
        entry.parentId = index === 0 ? null : `v1-${index}`;
        diagnostics.warnings.push(`synthesized id for v1 entry ${index + 1} in ${input.path}`);
      } else {
        diagnostics.warnings.push(`dropped pi entry without string id in ${input.path}`);
        return;
      }
    }
    entries.push(entry);
  });

  const byId = new Map<string, PiEntry>();
  const children = new Map<string | null, PiEntry[]>();
  for (const entry of entries) {
    byId.set(entry.id!, entry);
    const parent = entry.parentId ?? null;
    const list = children.get(parent) ?? [];
    list.push(entry);
    children.set(parent, list);
  }

  const leaves = entries.filter((entry) => (children.get(entry.id!) ?? []).length === 0);
  const paths = (leaves.length > 0 ? leaves : entries.slice(-1)).map((leaf) => pathToRoot(leaf, byId));
  paths.sort((a, b) => lastTimestamp(b).localeCompare(lastTimestamp(a)) || b.length - a.length);

  const trunkPath = paths[0] ?? [];
  const trunkId = sessionId;
  const trajectories: NormalizedTrajectory[] = [];
  const trunk = foldPath({
    path: trunkPath,
    sessionId,
    trajectoryId: trunkId,
    cwd,
    sourcePath: input.path,
  });
  trajectories.push(trunk);

  const pathByLeaf = new Map<string, PiEntry[]>();
  const trajByLeaf = new Map<string, NormalizedTrajectory>();
  const trunkLeaf = trunkPath[trunkPath.length - 1]?.id;
  if (trunkLeaf) {
    pathByLeaf.set(trunkLeaf, trunkPath);
    trajByLeaf.set(trunkLeaf, trunk);
  }

  const remaining = paths.slice(1).map((path) => ({
    path,
    leafId: path[path.length - 1]?.id ?? "unknown",
  }));
  remaining.sort(
    (a, b) =>
      a.path.length - b.path.length ||
      lastTimestamp(a.path).localeCompare(lastTimestamp(b.path)) ||
      a.leafId.localeCompare(b.leafId),
  );

  for (const item of remaining) {
    const parent = nearestParent(item.path, pathByLeaf, trajByLeaf, trunk, trunkPath);
    const forkId = `${sessionId}#${item.leafId}`;
    const forkIndex = commonPrefixLength(parent.path, item.path);
    const delta = item.path.slice(forkIndex);
    const child = foldPath({
      path: delta,
      sessionId,
      trajectoryId: forkId,
      cwd,
      sourcePath: input.path,
    });
    child.parentTrajectoryId = parent.trajectory.trajectoryId;
    child.parentReason = "fork";
    child.parentStepsExcluded = true;
    child.parentStepId = parentStepForFork(parent.trajectory, parent.path, forkIndex);
    trajectories.push(child);
    parent.trajectory.childTrajectoryIds = [...(parent.trajectory.childTrajectoryIds ?? []), forkId];
    pathByLeaf.set(item.leafId, item.path);
    trajByLeaf.set(item.leafId, child);
  }

  if (parentSession) {
    trunk.parentReason = "fork";
  }

  return {
    sessionId,
    harness: "pi",
    cwd,
    sourcePath: input.path,
    trajectories,
    diagnostics: {
      ...diagnostics,
      warnings: parentSession
        ? [...diagnostics.warnings, `parentSession:${parentSession}`]
        : diagnostics.warnings,
    },
  };
}

export function linkPiParentSessions(sessions: NormalizedSession[]): NormalizedSession[] {
  const pi = sessions.filter((session) => session.harness === "pi");
  const byPath = new Map(pi.map((session) => [normalizePath(session.sourcePath), session]));
  const byId = new Map(pi.map((session) => [session.sessionId, session]));
  for (const session of pi) {
    const marker = session.diagnostics?.warnings.find((warning) => warning.startsWith("parentSession:"));
    if (!marker) continue;
    const parentRef = marker.slice("parentSession:".length);
    const parent =
      byPath.get(normalizePath(parentRef)) ??
      byId.get(basenameId(parentRef)) ??
      pi.find((item) => normalizePath(item.sourcePath).endsWith(normalizePath(parentRef)));
    const trunk = session.trajectories.find((trajectory) => !trajectory.parentTrajectoryId) ?? session.trajectories[0];
    if (!trunk) continue;
    if (parent) {
      trunk.parentTrajectoryId = parent.sessionId;
      trunk.parentReason = "fork";
      const parentTrunk = parent.trajectories.find((trajectory) => trajectory.trajectoryId === parent.sessionId) ?? parent.trajectories[0];
      if (parentTrunk) {
        parentTrunk.childTrajectoryIds = [...(parentTrunk.childTrajectoryIds ?? []), trunk.trajectoryId];
      }
    }
    if (session.diagnostics) {
      session.diagnostics.warnings = session.diagnostics.warnings.filter((warning) => !warning.startsWith("parentSession:"));
      if (!parent) {
        session.diagnostics.warnings.push(`parent session ${parentRef} is not available`);
      }
    }
  }
  return sessions;
}

function nearestParent(
  path: PiEntry[],
  pathByLeaf: Map<string, PiEntry[]>,
  trajByLeaf: Map<string, NormalizedTrajectory>,
  trunk: NormalizedTrajectory,
  trunkPath: PiEntry[],
): { trajectory: NormalizedTrajectory; path: PiEntry[] } {
  let best: { trajectory: NormalizedTrajectory; path: PiEntry[]; prefix: number } = {
    trajectory: trunk,
    path: trunkPath,
    prefix: commonPrefixLength(trunkPath, path),
  };
  for (const [leafId, otherPath] of pathByLeaf) {
    const trajectory = trajByLeaf.get(leafId);
    if (!trajectory) continue;
    const prefix = commonPrefixLength(otherPath, path);
    if (prefix > best.prefix || (prefix === best.prefix && otherPath.length > best.path.length)) {
      best = { trajectory, path: otherPath, prefix };
    }
  }
  return { trajectory: best.trajectory, path: best.path };
}

function foldPath(args: {
  path: PiEntry[];
  sessionId: string;
  trajectoryId: string;
  cwd?: string;
  sourcePath: string;
}): NormalizedTrajectory {
  const steps: NormalizedStep[] = [];
  let current: NormalizedStep | undefined;
  let stepId = 0;
  let model: string | undefined;
  let status = "completed";
  const pending = new Map<string, ReturnType<typeof fillAction>>();

  const open = (source: NormalizedStep["source"], entry: PiEntry): NormalizedStep => {
    stepId += 1;
    current = {
      stepId,
      source,
      text: "",
      actions: [],
      startTime: entry.timestamp,
      endTime: entry.timestamp,
      eventIds: entry.id ? [entry.id] : undefined,
      model,
    };
    steps.push(current);
    return current;
  };

  for (const entry of args.path) {
    if (entry.type === "model_change") {
      model = asString((entry as unknown as Record<string, unknown>)["modelId"]) ?? model;
      continue;
    }
    if (entry.type === "compaction") {
      current = undefined;
      const step = open("system", entry);
      step.text = entry.summary ?? "";
      step.compaction = {
        trigger: "limit",
        summary: entry.summary,
        tokensBefore: entry.tokensBefore,
      };
      const usage = metricsFromPi(entry.usage);
      if (usage) step.metrics = usage;
      current = undefined;
      continue;
    }
    if (entry.type === "branch_summary") {
      current = undefined;
      const step = open("system", entry);
      step.text = entry.summary ?? "";
      step.branchSummary = { summary: entry.summary, fromId: entry.fromId };
      const usage = metricsFromPi(entry.usage);
      if (usage) step.metrics = usage;
      current = undefined;
      continue;
    }
    if (entry.type === "usage") {
      const usage = metricsFromPi(entry.usage);
      if (!usage) continue;
      if (current) {
        current.metrics = mergeMetrics(current.metrics, usage);
        if (entry.id) current.eventIds = [...(current.eventIds ?? []), entry.id];
      } else {
        const last = steps[steps.length - 1];
        if (last) {
          last.metrics = mergeMetrics(last.metrics, usage);
          if (entry.id) last.eventIds = [...(last.eventIds ?? []), entry.id];
        } else {
          const step = open("system", entry);
          step.metrics = usage;
          current = undefined;
        }
      }
      continue;
    }
    if (entry.type !== "message" || !entry.message) continue;
    const role = asString(entry.message["role"]);
    if (role === "user") {
      current = undefined;
      status = "running";
      const step = open("user", entry);
      step.text = contentToText(entry.message["content"]);
      current = undefined;
      continue;
    }
    if (role === "system" || role === "hookMessage" || role === "custom") {
      current = undefined;
      const step = open("system", entry);
      step.text = contentToText(entry.message["content"]) || flattenSections(entry.message);
      current = undefined;
      continue;
    }
    if (role === "assistant") {
      current = open("agent", entry);
      model = asString(entry.message["model"]) ?? model;
      current.model = model;
      const content = asArray(entry.message["content"]) ?? [];
      for (const block of content) {
        const part = asRecord(block);
        if (!part) continue;
        const partType = asString(part["type"]);
        if (partType === "text") {
          const text = asString(part["text"]) ?? "";
          current.text = current.text ? `${current.text}\n${text}` : text;
        } else if (partType === "thinking") {
          const thinking = asString(part["thinking"]) ?? asString(part["text"]) ?? "";
          current.reasoning = current.reasoning ? `${current.reasoning}\n${thinking}` : thinking;
        } else if (partType === "toolCall" || partType === "tool_use") {
          const actionId =
            asString(part["id"]) ?? asString(part["toolCallId"]) ?? `call-${current.stepId}-${current.actions.length}`;
          const name = asString(part["name"]) ?? asString(part["toolName"]) ?? "unknown";
          const argsObj = asRecord(part["arguments"]) ?? asRecord(part["input"]) ?? {};
          const action = fillAction(
            {
              actionId,
              name,
              arguments: argsObj,
              outputText: "",
              errored: false,
            },
            args.cwd,
          );
          current.actions.push(action);
          pending.set(actionId, action);
          current.stopReason = "tools";
        }
      }
      const usage = metricsFromPi(asRecord(entry.message["usage"]));
      if (usage) current.metrics = usage;
      const stop = asString(entry.message["stopReason"]);
      if (stop === "stop") {
        current.stopReason = "completed";
        status = "completed";
      }
      if (stop === "toolUse" || stop === "tool_use") {
        current.stopReason = "tools";
        status = "running";
      }
      if (stop === "aborted") {
        current.stopReason = "cancelled";
        status = "cancelled";
      }
      if (stop === "error") {
        current.stopReason = "error";
        status = "failed";
      }
      if (stop === "length") {
        current.stopReason = "max_tokens";
        status = "failed";
      }
      continue;
    }
    if (role === "toolResult") {
      const actionId = asString(entry.message["toolCallId"]) ?? "";
      const existing = pending.get(actionId);
      const text = contentToText(entry.message["content"]);
      const isError = asBoolean(entry.message["isError"]) ?? false;
      if (existing) {
        existing.outputText = text;
        existing.errored = isError;
      }
      const owner = current ?? [...steps].reverse().find((step) => step.source === "agent");
      if (owner) {
        owner.endTime = entry.timestamp ?? owner.endTime;
        if (entry.id) owner.eventIds = [...(owner.eventIds ?? []), entry.id];
      }
    }
  }

  if (status === "running") {
    const last = steps[steps.length - 1];
    if (last?.stopReason === "completed") status = "completed";
    else if (last?.source === "user") status = "running";
  }

  return {
    trajectoryId: args.trajectoryId,
    sessionId: args.sessionId,
    harness: "pi",
    cwd: args.cwd,
    model,
    agentName: "pi",
    steps,
    status,
    sourcePath: args.sourcePath,
    startTime: steps[0]?.startTime,
    endTime: steps[steps.length - 1]?.endTime,
  };
}

function pathToRoot(leaf: PiEntry, byId: Map<string, PiEntry>): PiEntry[] {
  const path: PiEntry[] = [];
  let current: PiEntry | undefined = leaf;
  const seen = new Set<string>();
  while (current) {
    if (current.id) {
      if (seen.has(current.id)) break;
      seen.add(current.id);
    }
    path.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path.reverse();
}

function commonPrefixLength(a: PiEntry[], b: PiEntry[]): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i]?.id === b[i]?.id) i += 1;
  return i;
}

function lastTimestamp(path: PiEntry[]): string {
  return path[path.length - 1]?.timestamp ?? "";
}

function stepIdForEntry(trajectory: NormalizedTrajectory, entryId?: string): number | undefined {
  if (!entryId) return undefined;
  return trajectory.steps.find((step) => step.eventIds?.includes(entryId))?.stepId;
}

function parentStepForFork(trajectory: NormalizedTrajectory, path: PiEntry[], forkIndex: number): number {
  for (let i = forkIndex - 1; i >= 0; i--) {
    const stepId = stepIdForEntry(trajectory, path[i]?.id);
    if (stepId) return stepId;
  }
  return Math.max(1, trajectory.steps.length);
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  const blocks = asArray(content) ?? [];
  return blocks
    .map((block) => {
      if (typeof block === "string") return block;
      const part = asRecord(block);
      return asString(part?.["text"]) ?? "";
    })
    .filter(Boolean)
    .join("\n");
}

function flattenSections(message: Record<string, unknown>): string {
  const sections = asRecord(message["sections"]);
  if (!sections) return "";
  return Object.values(sections)
    .filter((value): value is string => typeof value === "string")
    .join("\n");
}

function metricsFromPi(usage: Record<string, unknown> | undefined): Metrics | undefined {
  if (!usage) return undefined;
  const input = asNumber(usage["input"]) ?? 0;
  const cacheRead = asNumber(usage["cacheRead"]) ?? 0;
  const cacheWrite = asNumber(usage["cacheWrite"]) ?? 0;
  const output = asNumber(usage["output"]);
  const cost = asRecord(usage["cost"]);
  const total = asNumber(cost?.["total"]);
  return {
    inputTokens: input + cacheRead + cacheWrite,
    outputTokens: output,
    cacheReadTokens: cacheRead || undefined,
    cacheWriteTokens: cacheWrite || undefined,
    reasoningTokens: asNumber(usage["reasoning"]),
    costUsd: total,
    costSource: cost ? "reported" : undefined,
  };
}

function mergeMetrics(a: Metrics | undefined, b: Metrics): Metrics {
  if (!a) return b;
  return {
    inputTokens: (a.inputTokens ?? 0) + (b.inputTokens ?? 0),
    outputTokens: (a.outputTokens ?? 0) + (b.outputTokens ?? 0),
    cacheReadTokens: sumOptional(a.cacheReadTokens, b.cacheReadTokens),
    cacheWriteTokens: sumOptional(a.cacheWriteTokens, b.cacheWriteTokens),
    reasoningTokens: sumOptional(a.reasoningTokens, b.reasoningTokens),
    costUsd: a.costUsd !== undefined || b.costUsd !== undefined ? (a.costUsd ?? 0) + (b.costUsd ?? 0) : undefined,
    costSource: a.costSource ?? b.costSource,
  };
}

function sumOptional(a?: number, b?: number): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  return (a ?? 0) + (b ?? 0);
}

function basenameId(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  const match = base.match(/_([^_]+)\.jsonl$/);
  return match?.[1] ?? base.replace(/\.jsonl$/i, "");
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/");
}
