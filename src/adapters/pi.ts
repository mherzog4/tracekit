import type {
  Metrics,
  NormalizedSession,
  NormalizedStep,
  NormalizedTrajectory,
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
}

export function parsePiSession(input: PiParseInput): NormalizedSession {
  const parsed = parseJsonl(input.text, { tolerateTornFinalLine: true });
  const records = parsed.records.map(asRecord).filter(Boolean) as Record<string, unknown>[];
  const header = records.find((record) => asString(record["type"]) === "session");
  const sessionId = asString(header?.["id"]) ?? basenameId(input.path);
  const cwd = asString(header?.["cwd"]);
  const entries = records
    .filter((record) => asString(record["type"]) !== "session")
    .map((record) => record as unknown as PiEntry)
    .filter((entry) => typeof entry.id === "string");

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
  // Active leaf is the most recently written leaf; remaining root-to-leaf paths are forks.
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

  for (let i = 1; i < paths.length; i++) {
    const path = paths[i] ?? [];
    const forkId = `${sessionId}#fork-${i}`;
    const forkPoint = commonPrefixLength(trunkPath, path);
    const child = foldPath({
      path,
      sessionId,
      trajectoryId: forkId,
      cwd,
      sourcePath: input.path,
      originalTrajectoryId: trunkId,
      originalPrefixCount: forkPoint,
    });
    child.parentTrajectoryId = trunkId;
    child.parentReason = "fork";
    child.parentStepId = Math.max(1, Math.min(forkPoint, trunk.steps.length));
    trajectories.push(child);
    trunk.childTrajectoryIds = [...(trunk.childTrajectoryIds ?? []), forkId];
  }

  if (header?.["parentSession"]) {
    trunk.parentReason = trunk.parentReason ?? "fork";
  }

  return {
    sessionId,
    harness: "pi",
    cwd,
    sourcePath: input.path,
    trajectories,
  };
}

function foldPath(args: {
  path: PiEntry[];
  sessionId: string;
  trajectoryId: string;
  cwd?: string;
  sourcePath: string;
  originalTrajectoryId?: string;
  originalPrefixCount?: number;
}): NormalizedTrajectory {
  const steps: NormalizedStep[] = [];
  let current: NormalizedStep | undefined;
  let stepId = 0;
  let model: string | undefined;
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
    };
    if (
      args.originalTrajectoryId &&
      args.originalPrefixCount !== undefined &&
      stepId <= args.originalPrefixCount
    ) {
      current.originalTrajectoryId = args.originalTrajectoryId;
      current.originalTrajectoryReason = "fork";
    }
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
      step.compaction = { trigger: "manual", summary: entry.summary };
      const usage = metricsFromPi(entry.usage);
      if (usage) step.metrics = usage;
      current = undefined;
      continue;
    }
    if (entry.type === "usage") {
      const usage = metricsFromPi(entry.usage);
      if (usage && current) {
        current.metrics = mergeMetrics(current.metrics, usage);
      }
      continue;
    }
    if (entry.type !== "message" || !entry.message) continue;
    const role = asString(entry.message["role"]);
    if (role === "user") {
      current = undefined;
      const step = open("user", entry);
      step.text = contentToText(entry.message["content"]);
      current = undefined;
      continue;
    }
    if (role === "system") {
      current = undefined;
      const step = open("system", entry);
      step.text = contentToText(entry.message["content"]) || flattenSections(entry.message);
      current = undefined;
      continue;
    }
    if (role === "assistant") {
      current = open("agent", entry);
      model = asString(entry.message["model"]) ?? model;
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
      if (stop === "stop") current.stopReason = "completed";
      if (stop === "toolUse" || stop === "tool_use") current.stopReason = "tools";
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
      if (current) current.endTime = entry.timestamp ?? current.endTime;
    }
  }

  return {
    trajectoryId: args.trajectoryId,
    sessionId: args.sessionId,
    harness: "pi",
    cwd: args.cwd,
    model,
    agentName: "pi",
    steps,
    status: "completed",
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
  return {
    inputTokens: input + cacheRead + cacheWrite,
    outputTokens: output,
    cacheReadTokens: cacheRead || undefined,
    cacheWriteTokens: cacheWrite || undefined,
    reasoningTokens: asNumber(usage["reasoning"]),
    costUsd: asNumber(cost?.["total"]),
    costSource: cost ? "reported" : undefined,
  };
}

function mergeMetrics(a: Metrics | undefined, b: Metrics): Metrics {
  if (!a) return b;
  return {
    inputTokens: (a.inputTokens ?? 0) + (b.inputTokens ?? 0),
    outputTokens: (a.outputTokens ?? 0) + (b.outputTokens ?? 0),
    cacheReadTokens: (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0) || undefined,
    cacheWriteTokens: (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0) || undefined,
    costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0) || undefined,
    costSource: a.costSource ?? b.costSource,
  };
}

function basenameId(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  const match = base.match(/_([^_]+)\.jsonl$/);
  return match?.[1] ?? base.replace(/\.jsonl$/i, "");
}
