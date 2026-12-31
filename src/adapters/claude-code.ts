import type {
  Metrics,
  NormalizedAction,
  NormalizedSession,
  NormalizedStep,
  NormalizedTrajectory,
  SessionDiagnostics,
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
  logicalParentUuid?: string | null;
  sessionId?: string;
  timestamp?: string;
  cwd?: string;
  version?: string;
  isSidechain?: boolean;
  isCompactSummary?: boolean;
  isMeta?: boolean;
  isApiErrorMessage?: boolean;
  agentId?: string;
  subtype?: string;
  content?: unknown;
  message?: Record<string, unknown>;
  toolUseResult?: unknown;
  compactMetadata?: Record<string, unknown>;
  summary?: string;
  leafUuid?: string;
}

interface FoldResult {
  trajectory: NormalizedTrajectory;
  diagnostics: SessionDiagnostics;
}

const INTERRUPT_RE = /\[Request interrupted by user(?: for tool use)?\]/i;

export function parseClaudeCodeSession(input: ClaudeParseInput): NormalizedSession {
  const parsed = parseJsonl(input.sessionText, { tolerateTornFinalLine: true });
  const rawLines = parsed.records
    .map((record) => asRecord(record) as ClaudeLine | undefined)
    .filter(Boolean) as ClaudeLine[];
  const lines = dedupeByUuid(rawLines);
  const sessionId = lines.find((line) => line.sessionId)?.sessionId ?? basenameId(input.sessionPath);
  const cwd = lines.find((line) => line.cwd)?.cwd;
  const version = lines.find((line) => line.version)?.version;
  const model = firstModel(lines);

  const diagnostics: SessionDiagnostics = {
    tornFinalLine: parsed.tornFinalLine,
    skippedBlank: parsed.skippedBlank,
    skippedMalformed: parsed.skippedMalformed,
    warnings: [],
  };
  if (parsed.tornFinalLine) {
    diagnostics.warnings.push(`torn final line in ${input.sessionPath}`);
  }
  if (parsed.skippedMalformed > 0) {
    diagnostics.warnings.push(
      `${parsed.skippedMalformed} malformed line(s) skipped in ${input.sessionPath}`,
    );
  }

  const mainLines = lines.filter((line) => !line.isSidechain);
  const inlineSidechains = groupInlineSidechains(lines.filter((line) => line.isSidechain));

  const branches = splitBranches(mainLines);
  const rootFold = foldClaudeLines({
    lines: branches.trunk,
    sessionId,
    trajectoryId: sessionId,
    harnessCwd: cwd,
    sourcePath: input.sessionPath,
    model,
    version,
  });
  const root = rootFold.trajectory;
  const trajectories: NormalizedTrajectory[] = [root];

  for (const fork of branches.forks) {
    const child = foldClaudeLines({
      lines: fork.lines,
      sessionId,
      trajectoryId: `${sessionId}#fork-${fork.leafId}`,
      harnessCwd: cwd,
      sourcePath: input.sessionPath,
      model,
      version,
    }).trajectory;
    child.parentTrajectoryId = sessionId;
    child.parentReason = "fork";
    child.parentStepId = stepIdForUuid(root, fork.branchUuid) ?? Math.max(1, root.steps.length);
    markCopiedPrefix(child, root);
    trajectories.push(child);
    root.childTrajectoryIds = [...(root.childTrajectoryIds ?? []), child.trajectoryId];
  }

  const children = [
    ...inlineSidechains.map((group) => ({
      path: `${input.sessionPath}#sidechain-${group.agentId}`,
      text: "",
      lines: group.lines,
      meta: undefined as Record<string, unknown> | undefined,
      agentId: group.agentId,
    })),
    ...(input.subagents ?? []).map((sub) => {
      const subParsed = parseJsonl(sub.text, { tolerateTornFinalLine: true });
      if (subParsed.tornFinalLine) diagnostics.tornFinalLine = true;
      diagnostics.skippedBlank += subParsed.skippedBlank;
      diagnostics.skippedMalformed += subParsed.skippedMalformed;
      if (subParsed.tornFinalLine) diagnostics.warnings.push(`torn final line in ${sub.path}`);
      if (subParsed.skippedMalformed > 0) {
        diagnostics.warnings.push(`${subParsed.skippedMalformed} malformed line(s) skipped in ${sub.path}`);
      }
      const subLines = dedupeByUuid(
        subParsed.records.map((record) => asRecord(record) as ClaudeLine | undefined).filter(Boolean) as ClaudeLine[],
      );
      return {
        path: sub.path,
        text: sub.text,
        lines: subLines,
        meta: sub.metaText ? asRecord(safeJson(sub.metaText)) : undefined,
        agentId: agentIdFromPath(sub.path),
      };
    }),
  ];

  const byAgent = new Map<string, NormalizedTrajectory>();
  for (const child of children) {
    const parentAgentId = asString(child.meta?.["parentAgentId"]);
    const parentTrajectoryId = parentAgentId ? `${sessionId}/subagent/${parentAgentId}` : sessionId;
    const childId = `${sessionId}/subagent/${child.agentId}`;
    const folded = foldClaudeLines({
      lines: child.lines,
      sessionId,
      trajectoryId: childId,
      harnessCwd: cwd,
      sourcePath: child.path,
      model: asString(child.meta?.["model"]) ?? model,
      version,
    }).trajectory;
    folded.parentTrajectoryId = parentTrajectoryId;
    folded.parentReason = "subagent";
    byAgent.set(child.agentId, folded);
    trajectories.push(folded);
  }

  for (const child of children) {
    const folded = byAgent.get(child.agentId);
    if (!folded) continue;
    const toolUseId = asString(child.meta?.["toolUseId"]) ?? asString(child.meta?.["toolUseID"]);
    const spawn =
      findSpawnAcross(trajectories, child.agentId, toolUseId) ??
      findSpawn(trajectories.find((item) => item.trajectoryId === folded.parentTrajectoryId) ?? root, child.agentId, toolUseId);
    if (spawn) {
      folded.parentStepId = spawn.stepId;
      folded.parentTrajectoryId = spawn.trajectoryId;
      spawn.action.childTrajectoryId = folded.trajectoryId;
      spawn.action.canonicalType = "subagent";
    }
    const parent = trajectories.find((item) => item.trajectoryId === folded.parentTrajectoryId) ?? root;
    parent.childTrajectoryIds = [...(parent.childTrajectoryIds ?? []), folded.trajectoryId];
  }

  return {
    sessionId,
    harness: "claude-code",
    cwd,
    sourcePath: input.sessionPath,
    trajectories,
    diagnostics,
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
}): FoldResult {
  const ordered = orderByParentChain(args.lines);
  const steps: NormalizedStep[] = [];
  const pendingActions = new Map<string, NormalizedAction>();
  const seenUsage = new Set<string>();
  let currentAgent: NormalizedStep | undefined;
  let currentResponseId: string | undefined;
  let currentModel = args.model;
  let stepId = 0;
  let interrupted = false;
  let failed = false;
  let sawTurnDuration = false;
  let latestTurnOpen = false;
  let pendingCompact: { trigger: string; summary?: string; tokensBefore?: number; tokensAfter?: number } | undefined;

  const pushStep = (step: Omit<NormalizedStep, "stepId">): NormalizedStep => {
    stepId += 1;
    const full = { ...step, stepId };
    steps.push(full);
    return full;
  };

  const flushCompact = (timestamp?: string, uuid?: string, summary?: string) => {
    if (!pendingCompact && !summary) return;
    const mark = pendingCompact ?? { trigger: "limit" };
    currentAgent = undefined;
    currentResponseId = undefined;
    pushStep({
      source: "system",
      text: summary ?? mark.summary ?? "",
      actions: [],
      startTime: timestamp,
      endTime: timestamp,
      eventIds: uuid ? [uuid] : undefined,
      compaction: {
        trigger: mark.trigger,
        summary: summary ?? mark.summary,
        tokensBefore: mark.tokensBefore,
        tokensAfter: mark.tokensAfter,
      },
    });
    pendingCompact = undefined;
  };

  for (const line of ordered) {
    const type = line.type;
    const record = line as unknown as Record<string, unknown>;

    if (type === "summary" || asString(record["type"]) === "summary") {
      const summary = asString(record["summary"]) ?? asString(record["content"]) ?? "";
      flushCompact(line.timestamp, line.uuid, summary);
      if (!steps[steps.length - 1]?.compaction) {
        pushStep({
          source: "system",
          text: summary,
          actions: [],
          startTime: line.timestamp,
          endTime: line.timestamp,
          eventIds: line.uuid ? [line.uuid] : undefined,
          compaction: { trigger: "manual", summary },
        });
      }
      continue;
    }

    if (type === "user") {
      const message = line.message ?? {};
      const content = message["content"];
      const toolUseResult = asRecord(line.toolUseResult) ?? undefined;
      const toolResults = extractToolResults(content, toolUseResult, line.toolUseResult);
      if (toolResults.length > 0) {
        for (const result of toolResults) {
          const existing = pendingActions.get(result.toolUseId);
          if (existing) {
            existing.outputText = result.text;
            existing.errored = result.isError;
            if (result.exitCode !== undefined) existing.exitCode = result.exitCode;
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
                exitCode: result.exitCode,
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

      const text = contentToText(content);
      if (INTERRUPT_RE.test(text)) {
        interrupted = true;
        latestTurnOpen = false;
        currentAgent = undefined;
        currentResponseId = undefined;
        pushStep({
          source: "user",
          text,
          actions: [],
          startTime: line.timestamp,
          endTime: line.timestamp,
          eventIds: line.uuid ? [line.uuid] : undefined,
          stopReason: "cancelled",
        });
        continue;
      }

      const isCompactSummary =
        line.isCompactSummary === true ||
        asBoolean(record["isCompactSummary"]) === true ||
        asString(message["subtype"]) === "compact";
      if (isCompactSummary) {
        flushCompact(line.timestamp, line.uuid, text);
        continue;
      }

      if (pendingCompact) flushCompact(line.timestamp, line.uuid);

      interrupted = false;
      failed = false;
      sawTurnDuration = false;
      latestTurnOpen = true;
      currentAgent = undefined;
      currentResponseId = undefined;
      pushStep({
        source: "user",
        text,
        actions: [],
        startTime: line.timestamp,
        endTime: line.timestamp,
        eventIds: line.uuid ? [line.uuid] : undefined,
      });
      continue;
    }

    if (type === "assistant") {
      if (pendingCompact) flushCompact(line.timestamp, line.uuid);
      const message = line.message ?? {};
      const responseId = asString(message["id"]);
      const content = asArray(message["content"]) ?? [];
      const usage = metricsFromAnthropic(asRecord(message["usage"]));
      const stop = mapStopReason(asString(message["stop_reason"]));
      const lineModel = asString(message["model"]);
      if (lineModel) currentModel = lineModel;
      if (line.isApiErrorMessage || asBoolean(record["isApiErrorMessage"]) || message["error"]) {
        failed = true;
        latestTurnOpen = false;
      }
      if (stop === "completed") latestTurnOpen = false;

      const isNewResponse = !currentAgent || (responseId && currentResponseId && responseId !== currentResponseId);
      if (isNewResponse) {
        currentAgent = pushStep({
          source: "agent",
          text: "",
          actions: [],
          startTime: line.timestamp,
          endTime: line.timestamp,
          eventIds: line.uuid ? [line.uuid] : undefined,
          metrics: usage,
          stopReason: stop,
          model: currentModel,
        });
        currentResponseId = responseId;
        if (responseId) seenUsage.add(responseId);
      } else if (currentAgent) {
        if (line.uuid) {
          currentAgent.eventIds = [...(currentAgent.eventIds ?? []), line.uuid];
        }
        currentAgent.endTime = line.timestamp ?? currentAgent.endTime;
        if (usage && (!responseId || !seenUsage.has(responseId) || currentAgent.metrics)) {
          currentAgent.metrics = usage;
          if (responseId) seenUsage.add(responseId);
        }
        if (stop) currentAgent.stopReason = stop;
        if (currentModel) currentAgent.model = currentModel;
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
      const subtype = asString(record["subtype"]) ?? line.subtype;
      const text =
        asString(record["content"]) ??
        contentToText(line.message?.["content"]) ??
        "";
      if (subtype === "compact_boundary") {
        const meta = asRecord(record["compactMetadata"]) ?? line.compactMetadata;
        pendingCompact = {
          trigger: asString(meta?.["trigger"]) === "manual" ? "manual" : "limit",
          summary: text,
          tokensBefore: asNumber(meta?.["preTokens"]),
          tokensAfter: asNumber(meta?.["postTokens"]),
        };
        currentAgent = undefined;
        currentResponseId = undefined;
        continue;
      }
      if (subtype === "turn_duration") {
        sawTurnDuration = true;
        latestTurnOpen = false;
        continue;
      }
      if (subtype === "api_error") {
        failed = true;
        latestTurnOpen = false;
        currentAgent = undefined;
        pushStep({
          source: "system",
          text,
          actions: [],
          startTime: line.timestamp,
          endTime: line.timestamp,
          eventIds: line.uuid ? [line.uuid] : undefined,
          stopReason: "error",
        });
      }
    }
  }

  if (pendingCompact) flushCompact();

  return {
    trajectory: {
      trajectoryId: args.trajectoryId,
      sessionId: args.sessionId,
      harness: "claude-code",
      cwd: args.harnessCwd,
      model: currentModel,
      agentName: "claude-code",
      steps,
      status: inferStatus(steps, { interrupted, failed, sawTurnDuration, latestTurnOpen }),
      sourcePath: args.sourcePath,
      startTime: steps[0]?.startTime,
      endTime: steps[steps.length - 1]?.endTime,
    },
    diagnostics: { tornFinalLine: false, skippedBlank: 0, skippedMalformed: 0, warnings: [] },
  };
}

function splitBranches(lines: ClaudeLine[]): {
  trunk: ClaudeLine[];
  forks: Array<{ leafId: string; branchUuid?: string; lines: ClaudeLine[] }>;
} {
  const byId = indexByUuid(lines);
  if (byId.size === 0) return { trunk: lines, forks: [] };

  const conversation = lines.filter((line) => isConversationBearing(line) && line.uuid);
  const leaves = conversation.filter((line) => !hasConversationDescendant(line, lines, byId));
  if (leaves.length <= 1) {
    return { trunk: orderByParentChain(lines), forks: [] };
  }

  const fileIndex = new Map<string, number>();
  lines.forEach((line, index) => {
    if (line.uuid) fileIndex.set(line.uuid, index);
  });
  leaves.sort((a, b) => (fileIndex.get(b.uuid!) ?? 0) - (fileIndex.get(a.uuid!) ?? 0));
  const trunkLeaf = leaves[0]!;
  const trunkPath = pathToRoot(trunkLeaf, byId);
  const trunkIds = new Set(trunkPath.map((line) => line.uuid).filter(Boolean) as string[]);
  const extras = lines.filter((line) => !line.uuid);
  const trunk = [...trunkPath, ...extras.filter((line) => line.type === "system" || line.type === "summary")];

  const forks: Array<{ leafId: string; branchUuid?: string; lines: ClaudeLine[] }> = [];
  for (let i = 1; i < leaves.length; i++) {
    const leaf = leaves[i]!;
    const path = pathToRoot(leaf, byId);
    let branchUuid: string | undefined;
    for (const line of path) {
      if (line.uuid && trunkIds.has(line.uuid)) branchUuid = line.uuid;
    }
    forks.push({ leafId: leaf.uuid!, branchUuid, lines: path });
  }
  return { trunk, forks };
}

function orderByParentChain(lines: ClaudeLine[]): ClaudeLine[] {
  const byId = indexByUuid(lines);
  if (byId.size === 0) return lines;
  const children = childrenMap(lines, byId);
  const roots = lines.filter((line) => {
    const parent = parentKey(line);
    return !parent || !byId.has(parent);
  });

  const ordered: ClaudeLine[] = [];
  const seen = new Set<string>();
  const stack = [...roots].reverse();
  while (stack.length > 0) {
    const line = stack.pop()!;
    if (line.uuid) {
      if (seen.has(line.uuid)) continue;
      seen.add(line.uuid);
    }
    ordered.push(line);
    const kids = line.uuid ? [...(children.get(line.uuid) ?? [])].reverse() : [];
    for (const kid of kids) stack.push(kid);
  }
  for (const line of lines) {
    if (!line.uuid || !seen.has(line.uuid)) ordered.push(line);
  }
  return ordered;
}

function pathToRoot(leaf: ClaudeLine, byId: Map<string, ClaudeLine>): ClaudeLine[] {
  const path: ClaudeLine[] = [];
  let current: ClaudeLine | undefined = leaf;
  const seen = new Set<string>();
  while (current) {
    if (current.uuid) {
      if (seen.has(current.uuid)) break;
      seen.add(current.uuid);
    }
    path.push(current);
    const parent = parentKey(current);
    current = parent ? byId.get(parent) : undefined;
  }
  return path.reverse();
}

function parentKey(line: ClaudeLine): string | undefined {
  if (line.parentUuid) return line.parentUuid;
  if (line.logicalParentUuid) return line.logicalParentUuid;
  return undefined;
}

function indexByUuid(lines: ClaudeLine[]): Map<string, ClaudeLine> {
  const byId = new Map<string, ClaudeLine>();
  for (const line of lines) {
    if (line.uuid) byId.set(line.uuid, line);
  }
  return byId;
}

function childrenMap(lines: ClaudeLine[], byId: Map<string, ClaudeLine>): Map<string, ClaudeLine[]> {
  const children = new Map<string, ClaudeLine[]>();
  for (const line of lines) {
    const parent = parentKey(line);
    if (!parent || !byId.has(parent)) continue;
    const list = children.get(parent) ?? [];
    list.push(line);
    children.set(parent, list);
  }
  return children;
}

function dedupeByUuid(lines: ClaudeLine[]): ClaudeLine[] {
  const firstIndex = new Map<string, number>();
  const merged = new Map<string, ClaudeLine>();
  const out: ClaudeLine[] = [];
  for (const line of lines) {
    if (!line.uuid) {
      out.push(line);
      continue;
    }
    const existing = merged.get(line.uuid);
    if (!existing) {
      firstIndex.set(line.uuid, out.length);
      merged.set(line.uuid, { ...line });
      out.push(merged.get(line.uuid)!);
      continue;
    }
    merged.set(line.uuid, mergeLine(existing, line));
    out[firstIndex.get(line.uuid)!] = merged.get(line.uuid)!;
  }
  return out;
}

function mergeLine(base: ClaudeLine, next: ClaudeLine): ClaudeLine {
  return {
    ...base,
    ...Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined && value !== null && value !== "")),
    uuid: base.uuid,
    parentUuid: base.parentUuid ?? next.parentUuid,
  };
}

function groupInlineSidechains(lines: ClaudeLine[]): Array<{ agentId: string; lines: ClaudeLine[] }> {
  const groups = new Map<string, ClaudeLine[]>();
  for (const line of lines) {
    const agentId = line.agentId ?? "inline";
    const list = groups.get(agentId) ?? [];
    list.push(line);
    groups.set(agentId, list);
  }
  return [...groups.entries()].map(([agentId, groupLines]) => ({ agentId, lines: groupLines }));
}

function isConversationBearing(line: ClaudeLine): boolean {
  return line.type === "user" || line.type === "assistant" || line.type === "system" || line.type === "summary";
}

function hasConversationDescendant(
  line: ClaudeLine,
  lines: ClaudeLine[],
  byId: Map<string, ClaudeLine>,
): boolean {
  if (!line.uuid) return false;
  for (const candidate of lines) {
    if (!candidate.uuid || candidate.uuid === line.uuid || !isConversationBearing(candidate)) continue;
    let current: ClaudeLine | undefined = candidate;
    const seen = new Set<string>();
    while (current) {
      const parent = parentKey(current);
      if (!parent || seen.has(parent)) break;
      if (parent === line.uuid) return true;
      seen.add(parent);
      current = byId.get(parent);
    }
  }
  return false;
}

function findSpawnAcross(
  trajectories: NormalizedTrajectory[],
  agentId: string,
  toolUseId?: string,
): { trajectoryId: string; stepId: number; action: NormalizedAction } | undefined {
  const matches: Array<{ trajectoryId: string; stepId: number; action: NormalizedAction; copied: boolean }> = [];
  for (const trajectory of trajectories) {
    const spawn = findSpawn(trajectory, agentId, toolUseId);
    if (!spawn) continue;
    const step = trajectory.steps.find((item) => item.stepId === spawn.stepId);
    matches.push({ ...spawn, copied: Boolean(step?.originalTrajectoryId) });
  }
  return matches.find((item) => !item.copied) ?? matches[0];
}

function findSpawn(
  trajectory: NormalizedTrajectory,
  agentId: string,
  toolUseId?: string,
): { trajectoryId: string; stepId: number; action: NormalizedAction } | undefined {
  for (const step of trajectory.steps) {
    for (const action of step.actions) {
      if (toolUseId && action.actionId === toolUseId) {
        return { trajectoryId: trajectory.trajectoryId, stepId: step.stepId, action };
      }
      if (action.childTrajectoryId === agentId || action.childTrajectoryId === `${trajectory.sessionId}/subagent/${agentId}`) {
        return { trajectoryId: trajectory.trajectoryId, stepId: step.stepId, action };
      }
    }
  }
  return undefined;
}

function stepIdForUuid(trajectory: NormalizedTrajectory, uuid?: string): number | undefined {
  if (!uuid) return undefined;
  return trajectory.steps.find((step) => step.eventIds?.includes(uuid))?.stepId;
}

function markCopiedPrefix(child: NormalizedTrajectory, parent: NormalizedTrajectory): void {
  const parentIds = new Set(parent.steps.flatMap((step) => step.eventIds ?? []));
  for (const step of child.steps) {
    if (step.eventIds?.some((id) => parentIds.has(id))) {
      step.originalTrajectoryId = parent.trajectoryId;
      step.originalTrajectoryReason = "fork";
    } else {
      break;
    }
  }
}

function extractToolResults(
  content: unknown,
  toolUseResult?: Record<string, unknown>,
  rawToolUseResult?: unknown,
): Array<{
  toolUseId: string;
  text: string;
  isError: boolean;
  agentId?: string;
  exitCode?: number;
}> {
  const blocks = asArray(content) ?? [];
  const out: Array<{
    toolUseId: string;
    text: string;
    isError: boolean;
    agentId?: string;
    exitCode?: number;
  }> = [];
  const agentId = asString(toolUseResult?.["agentId"]);
  const structuredExit = exitCodeFromUnknown(toolUseResult) ?? exitCodeFromUnknown(rawToolUseResult);
  for (const block of blocks) {
    const part = asRecord(block);
    if (!part || asString(part["type"]) !== "tool_result") continue;
    const toolUseId = asString(part["tool_use_id"]) ?? "";
    const text = contentToText(part["content"]) || (typeof rawToolUseResult === "string" ? rawToolUseResult : "");
    const exitCode = structuredExit ?? exitCodeFromText(text);
    const isError =
      asBoolean(part["is_error"]) ??
      asBoolean(toolUseResult?.["is_error"]) ??
      (exitCode !== undefined ? exitCode !== 0 : false);
    out.push({ toolUseId, text, isError, agentId, exitCode });
  }
  return out;
}

function exitCodeFromUnknown(value: unknown): number | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  return (
    asNumber(record["exitCode"]) ??
    asNumber(record["exit_code"]) ??
    asNumber(record["returnCode"]) ??
    asNumber(record["code"])
  );
}

function exitCodeFromText(text: string): number | undefined {
  const match =
    text.match(/exit(?:ed)?(?: with)? code[: ]+(\d+)/i) ??
    text.match(/Exit code[: ]+(\d+)/i) ??
    text.match(/return code[: ]+(\d+)/i);
  return match ? Number(match[1]) : undefined;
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

function inferStatus(
  steps: NormalizedStep[],
  flags: { interrupted: boolean; failed: boolean; sawTurnDuration: boolean; latestTurnOpen: boolean },
): string {
  if (steps.length === 0) return "running";
  if (flags.interrupted) return "cancelled";
  if (flags.failed) return "failed";
  const last = steps[steps.length - 1]!;
  if (last.stopReason === "cancelled") return "cancelled";
  if (flags.latestTurnOpen) return "running";
  if (last.stopReason === "completed" || flags.sawTurnDuration) return "completed";
  if (last.source === "agent" && last.stopReason === "tools") return "running";
  if (last.source === "user") return "running";
  if (last.source === "agent" && !last.stopReason) return "running";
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
