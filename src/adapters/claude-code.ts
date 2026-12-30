import type {
  Metrics,
  NormalizedAction,
  NormalizedSession,
  NormalizedStep,
  NormalizedTrajectory,
} from "../model/types";
import { fillAction } from "./canonical-fill";
import { asArray, asBoolean, asNumber, asRecord, asString, parseJsonl } from "./jsonl";

export interface ClaudeParseInput {
  sessionPath: string;
  sessionText: string;
  subagents?: Array<{ path: string; text: string; metaText?: string }>;
}

interface ClaudeLine {
  type?: string;
  uuid?: string;
  parentUuid?: string | null;
  sessionId?: string;
  timestamp?: string;
  cwd?: string;
  version?: string;
  isSidechain?: boolean;
  message?: Record<string, unknown>;
  toolUseResult?: Record<string, unknown>;
}

export function parseClaudeCodeSession(input: ClaudeParseInput): NormalizedSession {
  const parsed = parseJsonl(input.sessionText, { tolerateTornFinalLine: true });
  const lines = parsed.records.map((record) => asRecord(record) as ClaudeLine | undefined).filter(Boolean) as ClaudeLine[];
  const sessionId =
    lines.find((line) => line.sessionId)?.sessionId ??
    basenameId(input.sessionPath);
  const cwd = lines.find((line) => line.cwd)?.cwd;
  const version = lines.find((line) => line.version)?.version;
  const model = firstModel(lines);

  const root = foldClaudeLines({
    lines,
    sessionId,
    trajectoryId: sessionId,
    harnessCwd: cwd,
    sourcePath: input.sessionPath,
    model,
    version,
  });

  const trajectories: NormalizedTrajectory[] = [root];
  const spawnByAgent = new Map<string, { actionId: string; stepId: number }>();
  for (const step of root.steps) {
    for (const action of step.actions) {
      if (action.childTrajectoryId) {
        spawnByAgent.set(action.childTrajectoryId, { actionId: action.actionId, stepId: step.stepId });
      }
    }
  }

  for (const sub of input.subagents ?? []) {
    const subParsed = parseJsonl(sub.text, { tolerateTornFinalLine: true });
    const subLines = subParsed.records
      .map((record) => asRecord(record) as ClaudeLine | undefined)
      .filter(Boolean) as ClaudeLine[];
    const agentId = agentIdFromPath(sub.path);
    const meta = sub.metaText ? asRecord(safeJson(sub.metaText)) : undefined;
    const childId = `${sessionId}/subagent/${agentId}`;
    const child = foldClaudeLines({
      lines: subLines,
      sessionId,
      trajectoryId: childId,
      harnessCwd: cwd,
      sourcePath: sub.path,
      model: asString(meta?.["model"]) ?? model,
      version,
    });
    child.parentTrajectoryId = sessionId;
    child.parentReason = "subagent";
    const spawn = spawnByAgent.get(agentId) ?? spawnByAgent.get(childId);
    if (spawn) child.parentStepId = spawn.stepId;
    trajectories.push(child);
    root.childTrajectoryIds = [...(root.childTrajectoryIds ?? []), childId];

    const toolUseId = asString(meta?.["toolUseId"]) ?? asString(meta?.["toolUseID"]);
    if (toolUseId) {
      for (const step of root.steps) {
        for (const action of step.actions) {
          if (action.actionId === toolUseId) {
            action.childTrajectoryId = childId;
            action.canonicalType = "subagent";
          }
        }
      }
    }
  }

  return {
    sessionId,
    harness: "claude-code",
    cwd,
    sourcePath: input.sessionPath,
    trajectories,
  };
}

function foldClaudeLines(args: {
  lines: ClaudeLine[];
  sessionId: string;
  trajectoryId: string;
  harnessCwd?: string;
  sourcePath: string;
  model?: string;
  version?: string;
}): NormalizedTrajectory {
  const ordered = orderByParentChain(args.lines);
  const steps: NormalizedStep[] = [];
  const pendingActions = new Map<string, NormalizedAction>();
  let currentAgent: NormalizedStep | undefined;
  let currentResponseId: string | undefined;
  let stepId = 0;

  const pushStep = (step: Omit<NormalizedStep, "stepId">): NormalizedStep => {
    stepId += 1;
    const full = { ...step, stepId };
    steps.push(full);
    return full;
  };

  for (const line of ordered) {
    const type = line.type;
    if (type === "user") {
      const message = line.message ?? {};
      const content = message["content"];
      const toolResults = extractToolResults(content, line.toolUseResult);
      if (toolResults.length > 0) {
        for (const result of toolResults) {
          const existing = pendingActions.get(result.toolUseId);
          if (existing) {
            existing.outputText = result.text;
            existing.errored = result.isError;
            if (result.agentId) {
              existing.childTrajectoryId = result.agentId;
              existing.canonicalType = "subagent";
            }
          } else if (currentAgent) {
            const action = fillAction(
              {
                actionId: result.toolUseId,
                name: "unknown",
                arguments: {},
                outputText: result.text,
                errored: result.isError,
                childTrajectoryId: result.agentId,
              },
              args.harnessCwd,
            );
            currentAgent.actions.push(action);
          }
        }
        if (currentAgent) {
          currentAgent.endTime = line.timestamp ?? currentAgent.endTime;
        }
        continue;
      }

      currentAgent = undefined;
      currentResponseId = undefined;
      const text = contentToText(content);
      const isCompact =
        /compact/i.test(text) ||
        asString(message["subtype"]) === "compact" ||
        Boolean(asRecord(line as unknown as Record<string, unknown>)?.["isCompactSummary"]);
      pushStep({
        source: "user",
        text,
        actions: [],
        startTime: line.timestamp,
        endTime: line.timestamp,
        eventIds: line.uuid ? [line.uuid] : undefined,
        compaction: isCompact ? { trigger: "manual", summary: text } : undefined,
      });
      continue;
    }

    if (type === "assistant") {
      const message = line.message ?? {};
      const responseId = asString(message["id"]);
      const content = asArray(message["content"]) ?? [];
      const usage = metricsFromAnthropic(asRecord(message["usage"]));
      const stop = mapStopReason(asString(message["stop_reason"]));

      if (!currentAgent || (responseId && currentResponseId && responseId !== currentResponseId)) {
        currentAgent = pushStep({
          source: "agent",
          text: "",
          actions: [],
          startTime: line.timestamp,
          endTime: line.timestamp,
          eventIds: line.uuid ? [line.uuid] : undefined,
          metrics: usage,
          stopReason: stop,
        });
        currentResponseId = responseId;
      } else if (currentAgent) {
        if (line.uuid) {
          currentAgent.eventIds = [...(currentAgent.eventIds ?? []), line.uuid];
        }
        currentAgent.endTime = line.timestamp ?? currentAgent.endTime;
        if (usage) currentAgent.metrics = usage;
        if (stop) currentAgent.stopReason = stop;
      }

      if (!currentAgent) continue;
      for (const block of content) {
        const part = asRecord(block);
        if (!part) continue;
        const partType = asString(part["type"]);
        if (partType === "text") {
          const text = asString(part["text"]) ?? "";
          currentAgent.text = currentAgent.text ? `${currentAgent.text}\n${text}` : text;
        } else if (partType === "thinking") {
          const thinking = asString(part["thinking"]) ?? "";
          currentAgent.reasoning = currentAgent.reasoning
            ? `${currentAgent.reasoning}\n${thinking}`
            : thinking;
        } else if (partType === "tool_use") {
          const actionId = asString(part["id"]) ?? `tool-${currentAgent.stepId}-${currentAgent.actions.length}`;
          const name = asString(part["name"]) ?? "unknown";
          const toolInput = asRecord(part["input"]) ?? {};
          const action = fillAction(
            {
              actionId,
              name,
              arguments: toolInput,
              outputText: "",
              errored: false,
            },
            argsCwd(toolInput, args.harnessCwd),
          );
          currentAgent.actions.push(action);
          pendingActions.set(actionId, action);
          currentAgent.stopReason = currentAgent.stopReason ?? "tools";
        }
      }
      continue;
    }

    if (type === "system") {
      const subtype = asString((line as unknown as Record<string, unknown>)["subtype"]);
      const text =
        asString((line as unknown as Record<string, unknown>)["content"]) ??
        contentToText(line.message?.["content"]) ??
        "";
      if (subtype === "compact_boundary" || /compact/i.test(subtype ?? "") || /compact/i.test(text)) {
        currentAgent = undefined;
        pushStep({
          source: "system",
          text,
          actions: [],
          startTime: line.timestamp,
          endTime: line.timestamp,
          eventIds: line.uuid ? [line.uuid] : undefined,
          compaction: { trigger: "limit", summary: text },
        });
      }
    }
  }

  return {
    trajectoryId: args.trajectoryId,
    sessionId: args.sessionId,
    harness: "claude-code",
    cwd: args.harnessCwd,
    model: args.model,
    agentName: "claude-code",
    steps,
    status: inferStatus(steps),
    sourcePath: args.sourcePath,
    startTime: steps[0]?.startTime,
    endTime: steps[steps.length - 1]?.endTime,
  };
}

function orderByParentChain(lines: ClaudeLine[]): ClaudeLine[] {
  const byId = new Map<string, ClaudeLine>();
  for (const line of lines) {
    if (line.uuid) byId.set(line.uuid, line);
  }
  const children = new Map<string | null, ClaudeLine[]>();
  for (const line of lines) {
    const parent = line.parentUuid ?? null;
    const list = children.get(parent) ?? [];
    list.push(line);
    children.set(parent, list);
  }
  if (byId.size === 0) return lines;

  const roots = lines.filter((line) => !line.parentUuid || !byId.has(line.parentUuid));
  const ordered: ClaudeLine[] = [];
  const seen = new Set<string>();
  const visit = (line: ClaudeLine) => {
    if (line.uuid) {
      if (seen.has(line.uuid)) return;
      seen.add(line.uuid);
    }
    ordered.push(line);
    const kids = line.uuid ? children.get(line.uuid) ?? [] : [];
    for (const kid of kids) visit(kid);
  };
  for (const root of roots) visit(root);
  for (const line of lines) {
    if (!line.uuid || !seen.has(line.uuid)) ordered.push(line);
  }
  return ordered;
}

function extractToolResults(
  content: unknown,
  toolUseResult?: Record<string, unknown>,
): Array<{
  toolUseId: string;
  text: string;
  isError: boolean;
  agentId?: string;
}> {
  const blocks = asArray(content) ?? [];
  const out: Array<{ toolUseId: string; text: string; isError: boolean; agentId?: string }> = [];
  const agentId = asString(toolUseResult?.["agentId"]);
  for (const block of blocks) {
    const part = asRecord(block);
    if (!part || asString(part["type"]) !== "tool_result") continue;
    const toolUseId = asString(part["tool_use_id"]) ?? "";
    const isError = asBoolean(part["is_error"]) ?? asBoolean(toolUseResult?.["is_error"]) ?? false;
    const text = contentToText(part["content"]);
    out.push({ toolUseId, text, isError, agentId });
  }
  return out;
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  const blocks = asArray(content);
  if (!blocks) return "";
  return blocks
    .map((block) => {
      if (typeof block === "string") return block;
      const part = asRecord(block);
      if (!part) return "";
      return asString(part["text"]) ?? asString(part["thinking"]) ?? "";
    })
    .filter(Boolean)
    .join("\n");
}

function metricsFromAnthropic(usage: Record<string, unknown> | undefined): Metrics | undefined {
  if (!usage) return undefined;
  const rawInput = asNumber(usage["input_tokens"]) ?? 0;
  const cacheRead = asNumber(usage["cache_read_input_tokens"]) ?? 0;
  const cacheWrite = asNumber(usage["cache_creation_input_tokens"]) ?? 0;
  const output = asNumber(usage["output_tokens"]);
  return {
    inputTokens: rawInput + cacheRead + cacheWrite,
    outputTokens: output,
    cacheReadTokens: cacheRead || undefined,
    cacheWriteTokens: cacheWrite || undefined,
  };
}

function mapStopReason(reason: string | undefined): string | undefined {
  if (!reason) return undefined;
  if (reason === "tool_use") return "tools";
  if (reason === "end_turn") return "completed";
  if (reason === "max_tokens") return "max_tokens";
  return reason;
}

function firstModel(lines: ClaudeLine[]): string | undefined {
  for (const line of lines) {
    const model = asString(line.message?.["model"]);
    if (model) return model;
  }
  return undefined;
}

function inferStatus(steps: NormalizedStep[]): string {
  const last = steps[steps.length - 1];
  if (!last) return "running";
  if (last.stopReason === "completed") return "completed";
  if (last.stopReason === "cancelled") return "cancelled";
  return "completed";
}

function basenameId(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.jsonl$/i, "");
}

function agentIdFromPath(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/^agent-/, "").replace(/\.jsonl$/i, "");
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function argsCwd(args: Record<string, unknown>, fallback?: string): string | undefined {
  return asString(args["cwd"]) ?? fallback;
}

