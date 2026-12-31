import type {
  Metrics,
  NormalizedSession,
  NormalizedStep,
  NormalizedTrajectory,
  SessionDiagnostics,
} from "../model/types";
import { fillAction } from "./canonical-fill";
import { asArray, asNumber, asRecord, asString, parseJsonl } from "./jsonl";

export interface CodexParseInput {
  path: string;
  text: string;
}

export function parseCodexSession(input: CodexParseInput): NormalizedSession {
  const parsed = parseJsonl(input.text, { tolerateTornFinalLine: true });
  const records = parsed.records.map(asRecord).filter(Boolean) as Record<string, unknown>[];
  const metaLine = records.find((record) => asString(record["type"]) === "session_meta");
  const meta = asRecord(metaLine?.["payload"]) ?? {};
  const threadId = asString(meta["id"]) ?? asString(meta["session_id"]) ?? basenameId(input.path);
  const rootSessionId = asString(meta["session_id"]) ?? threadId;
  const cwd = asString(meta["cwd"]);
  const source = meta["source"];
  const isSubagent = isSubagentSource(source);
  const parentThreadId = parentFromSource(source) ?? asString(meta["parent_thread_id"]);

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

  const steps: NormalizedStep[] = [];
  let current: NormalizedStep | undefined;
  let stepId = 0;
  const actions = new Map<string, ReturnType<typeof fillAction>>();
  let model: string | undefined;
  let status: string = "running";
  let sawTaskStart = false;
  const skipEvents = pairCodexEventMessages(records);
  const seenUsageIds = new Set<string>();
  const hasUsageRecords = records.some((record) => asString(record["type"]) === "token_usage_record");
  let lastThreadUsage: Metrics | undefined;
  let summedUsage: Metrics | undefined;

  const open = (sourceKind: NormalizedStep["source"], timestamp?: string): NormalizedStep => {
    stepId += 1;
    current = {
      stepId,
      source: sourceKind,
      text: "",
      actions: [],
      startTime: timestamp,
      endTime: timestamp,
      model,
    };
    steps.push(current);
    return current;
  };

  const emitUser = (text: string, timestamp?: string) => {
    current = undefined;
    const step = open("user", timestamp);
    step.text = text;
    current = undefined;
  };

  const emitAgentText = (text: string, timestamp?: string) => {
    if (!current || current.source !== "agent") current = open("agent", timestamp);
    current.text = current.text ? `${current.text}\n${text}` : text;
    current.endTime = timestamp ?? current.endTime;
    current.stopReason = current.stopReason ?? "completed";
    if (model) current.model = model;
  };

  for (let index = 0; index < records.length; index++) {
    const record = records[index]!;
    const type = asString(record["type"]);
    const timestamp = asString(record["timestamp"]);
    const payload = asRecord(record["payload"]) ?? {};

    if (type === "turn_context") {
      model = asString(payload["model"]) ?? model;
      continue;
    }

    if (type === "compacted") {
      current = undefined;
      const summary = asString(payload["message"]) ?? "";
      const step = open("system", timestamp);
      step.text = summary;
      step.compaction = { trigger: "limit", summary };
      current = undefined;
      continue;
    }

    if (type === "event_msg") {
      const eventType = asString(payload["type"]);
      if (eventType === "task_started" || eventType === "turn_started") {
        sawTaskStart = true;
        status = "running";
        continue;
      }
      if (eventType === "task_complete" || eventType === "turn_complete") {
        const error = asRecord(payload["error"]);
        status = error ? "failed" : "completed";
        if (current?.source === "agent") {
          current.stopReason = error ? "error" : "completed";
        }
        continue;
      }
      if (eventType === "turn_aborted") {
        const reason = asString(payload["reason"]) ?? "interrupted";
        status = reason === "interrupted" || reason === "replaced" ? "cancelled" : "failed";
        if (current?.source === "agent") current.stopReason = status === "cancelled" ? "cancelled" : "error";
        continue;
      }
      if (eventType === "user_message") {
        if (skipEvents.has(index)) continue;
        status = "running";
        emitUser(asString(payload["message"]) ?? "", timestamp);
        continue;
      }
      if (eventType === "agent_message") {
        if (skipEvents.has(index)) continue;
        emitAgentText(asString(payload["message"]) ?? "", timestamp);
        continue;
      }
      if (eventType === "token_count") {
        if (hasUsageRecords) continue;
        const info = asRecord(payload["info"]);
        const metrics = metricsFromCodex(asRecord(info?.["last_token_usage"]));
        const total = metricsFromCodex(asRecord(info?.["total_token_usage"]));
        if (metrics) attachMetrics(metrics);
        if (total) lastThreadUsage = total;
        continue;
      }
      if (eventType === "item_completed") {
        applyCommandExecution(payload, actions);
        continue;
      }
      continue;
    }

    if (type === "token_usage_record") {
      const responseId = asString(payload["response_id"]);
      if (responseId && seenUsageIds.has(responseId)) continue;
      if (responseId) seenUsageIds.add(responseId);
      const metrics = metricsFromCodex(asRecord(payload["usage"]));
      const thread = metricsFromCodex(asRecord(payload["thread_token_usage"]));
      if (metrics) {
        attachMetrics(metrics);
        summedUsage = addMetrics(summedUsage, metrics);
      }
      if (thread) lastThreadUsage = thread;
      continue;
    }

    if (type !== "response_item") continue;
    const itemType = asString(payload["type"]);

    if (itemType === "message") {
      const role = asString(payload["role"]);
      const text = contentItemsToText(payload["content"]);
      if (role === "user") {
        status = "running";
        emitUser(text, timestamp);
      } else if (role === "assistant") {
        emitAgentText(text, timestamp);
      } else if (role === "developer") {
        current = undefined;
        const step = open("system", timestamp);
        step.text = text;
        current = undefined;
      }
      continue;
    }

    if (itemType === "reasoning") {
      if (!current || current.source !== "agent") current = open("agent", timestamp);
      const summary = reasoningText(payload);
      current.reasoning = current.reasoning ? `${current.reasoning}\n${summary}` : summary;
      current.endTime = timestamp ?? current.endTime;
      continue;
    }

    if (itemType === "function_call" || itemType === "custom_tool_call" || itemType === "local_shell_call") {
      if (!current || current.source !== "agent") current = open("agent", timestamp);
      const actionId = asString(payload["call_id"]) ?? asString(payload["id"]) ?? `call-${current.stepId}`;
      const name =
        asString(payload["name"]) ??
        (itemType === "local_shell_call" ? "local_shell_call" : "unknown");
      const args = parseArgs(payload["arguments"] ?? payload["action"] ?? payload["input"]);
      const action = fillAction(
        {
          actionId,
          name,
          arguments: args,
          outputText: "",
          errored: false,
        },
        cwd,
      );
      current.actions.push(action);
      actions.set(actionId, action);
      current.stopReason = "tools";
      current.endTime = timestamp ?? current.endTime;
      if (name === "spawn_agent") action.canonicalType = "subagent";
      continue;
    }

    if (itemType === "function_call_output" || itemType === "custom_tool_call_output") {
      const actionId = asString(payload["call_id"]) ?? "";
      const outcome = parseToolOutcome(payload);
      const existing = actions.get(actionId);
      if (existing) {
        existing.outputText = outcome.text;
        existing.errored = outcome.errored;
        if (outcome.exitCode !== undefined) existing.exitCode = outcome.exitCode;
        const childId = childIdFromSpawnOutput(outcome.text) ?? childIdFromSpawnOutput(payload["output"]);
        if (childId) {
          existing.childTrajectoryId = childId;
          existing.canonicalType = "subagent";
        }
      }
      if (current) current.endTime = timestamp ?? current.endTime;
      current = undefined;
    }
  }

  if (status === "running" && !sawTaskStart) {
    const last = steps[steps.length - 1];
    if (last?.source === "agent" && (last.stopReason === "completed" || last.actions.every((action) => action.outputText))) {
      status = "completed";
    } else if (!last) {
      status = "running";
    } else if (last.source === "user" || last.stopReason === "tools") {
      status = "running";
    } else {
      status = "completed";
    }
  }

  function attachMetrics(metrics: Metrics): void {
    if (current?.source === "agent") {
      current.metrics = current.metrics ? addMetrics(current.metrics, metrics) : metrics;
      return;
    }
    const lastAgent = [...steps].reverse().find((step) => step.source === "agent");
    if (lastAgent) {
      lastAgent.metrics = lastAgent.metrics ? addMetrics(lastAgent.metrics, metrics) : metrics;
      return;
    }
    const step = open("agent");
    step.metrics = metrics;
  }

  if (lastThreadUsage && summedUsage && !metricsClose(summedUsage, lastThreadUsage) && hasUsageRecords) {
    diagnostics.warnings.push(
      `token totals ${summedUsage.inputTokens ?? 0}/${summedUsage.outputTokens ?? 0} differ from Codex thread usage ${lastThreadUsage.inputTokens ?? 0}/${lastThreadUsage.outputTokens ?? 0}`,
    );
  }

  const trajectory: NormalizedTrajectory = {
    trajectoryId: threadId,
    sessionId: rootSessionId,
    harness: "codex-cli",
    cwd,
    model,
    agentName: "codex-cli",
    steps,
    status,
    sourcePath: input.path,
    startTime: steps[0]?.startTime,
    endTime: steps[steps.length - 1]?.endTime,
    parentTrajectoryId: isSubagent ? parentThreadId : undefined,
    parentReason: isSubagent ? "subagent" : undefined,
  };

  return {
    sessionId: rootSessionId,
    harness: "codex-cli",
    cwd,
    sourcePath: input.path,
    trajectories: [trajectory],
    diagnostics,
  };
}

export function joinCodexSessions(sessions: NormalizedSession[]): NormalizedSession[] {
  const others = sessions.filter((session) => session.harness !== "codex-cli");
  const codex = sessions.filter((session) => session.harness === "codex-cli");
  const byThread = new Map<string, NormalizedSession>();
  for (const session of codex) {
    const threadId = session.trajectories[0]?.trajectoryId ?? session.sessionId;
    const existing = byThread.get(threadId);
    byThread.set(threadId, existing ? preferCodexCopy(existing, session) : session);
  }

  const unique = [...byThread.values()];
  const groups = new Map<string, NormalizedSession[]>();
  for (const session of unique) {
    const rootId = resolveCodexRoot(session, byThread);
    session.sessionId = rootId;
    if (session.trajectories[0]) session.trajectories[0].sessionId = rootId;
    const list = groups.get(rootId) ?? [];
    list.push(session);
    groups.set(rootId, list);
  }

  const joined: NormalizedSession[] = [];
  for (const [rootId, group] of groups) {
    const parent =
      group.find((session) => session.trajectories[0]?.trajectoryId === rootId && !session.trajectories[0]?.parentTrajectoryId) ??
      group.find((session) => !session.trajectories[0]?.parentTrajectoryId) ??
      group[0]!;
    const trajectories = [...parent.trajectories];
    const diagnostics = mergeDiagnostics(parent.diagnostics, []);
    for (const session of group) {
      if (session === parent) continue;
      diagnostics.warnings.push(...(session.diagnostics?.warnings ?? []));
      diagnostics.tornFinalLine = diagnostics.tornFinalLine || Boolean(session.diagnostics?.tornFinalLine);
      diagnostics.skippedBlank += session.diagnostics?.skippedBlank ?? 0;
      diagnostics.skippedMalformed += session.diagnostics?.skippedMalformed ?? 0;
      for (const child of session.trajectories) {
        const parentId = child.parentTrajectoryId ?? rootId;
        child.parentTrajectoryId = parentId;
        child.parentReason = "subagent";
        const parentTraj = trajectories.find((item) => item.trajectoryId === parentId) ?? trajectories[0];
        if (parentTraj) {
          parentTraj.childTrajectoryIds = [...(parentTraj.childTrajectoryIds ?? []), child.trajectoryId];
          const spawn = parentTraj.steps
            .flatMap((step) => step.actions.map((action) => ({ step, action })))
            .find(
              ({ action }) =>
                action.childTrajectoryId === child.trajectoryId ||
                action.outputText.includes(child.trajectoryId),
            );
          if (spawn) {
            child.parentStepId = spawn.step.stepId;
            spawn.action.childTrajectoryId = child.trajectoryId;
            spawn.action.canonicalType = "subagent";
          }
        }
        trajectories.push(child);
      }
    }
    joined.push({
      ...parent,
      sessionId: rootId,
      trajectories,
      diagnostics,
    });
  }

  return [...others, ...joined];
}

export function preferCodexCopy(a: NormalizedSession, b: NormalizedSession): NormalizedSession {
  const score = (session: NormalizedSession): [number, number, number, number, string] => {
    const steps = session.trajectories.reduce((sum, trajectory) => sum + trajectory.steps.length, 0);
    const end = Date.parse(session.trajectories[0]?.endTime ?? "") || 0;
    const live = /[\\/]archived_sessions[\\/]/.test(session.sourcePath) ? 0 : 1;
    const plain = session.sourcePath.endsWith(".zst") ? 0 : 1;
    return [steps, end, live, plain, session.sourcePath];
  };
  const left = score(a);
  const right = score(b);
  for (let i = 0; i < left.length; i++) {
    if (left[i] === right[i]) continue;
    return (left[i] as number | string) > (right[i] as number | string) ? a : b;
  }
  return a;
}

function pairCodexEventMessages(records: Record<string, unknown>[]): Set<number> {
  const responses: Array<{ role: "user" | "agent"; text: string; paired: boolean }> = [];
  for (const record of records) {
    if (asString(record["type"]) !== "response_item") continue;
    const payload = asRecord(record["payload"]);
    if (asString(payload?.["type"]) !== "message") continue;
    const role = asString(payload?.["role"]);
    if (role !== "user" && role !== "assistant") continue;
    responses.push({
      role: role === "assistant" ? "agent" : "user",
      text: contentItemsToText(payload?.["content"]),
      paired: false,
    });
  }
  const skip = new Set<number>();
  records.forEach((record, index) => {
    if (asString(record["type"]) !== "event_msg") return;
    const payload = asRecord(record["payload"]) ?? {};
    const eventType = asString(payload["type"]);
    const role = eventType === "user_message" ? "user" : eventType === "agent_message" ? "agent" : undefined;
    if (!role) return;
    const text = asString(payload["message"]) ?? "";
    const match = responses.find((item) => !item.paired && item.role === role && item.text === text);
    if (!match) return;
    match.paired = true;
    skip.add(index);
  });
  return skip;
}

function resolveCodexRoot(session: NormalizedSession, byThread: Map<string, NormalizedSession>): string {
  let current = session;
  const seen = new Set<string>();
  while (true) {
    const trajectory = current.trajectories[0];
    const parentId = trajectory?.parentTrajectoryId;
    if (!parentId || seen.has(parentId)) break;
    seen.add(parentId);
    const parent = byThread.get(parentId);
    if (!parent) {
      return current.sessionId !== trajectory?.trajectoryId ? current.sessionId : parentId;
    }
    current = parent;
  }
  return current.trajectories[0]?.trajectoryId ?? current.sessionId;
}

function applyCommandExecution(
  payload: Record<string, unknown>,
  actions: Map<string, ReturnType<typeof fillAction>>,
): void {
  const item = asRecord(payload["item"]);
  if (!item || asString(item["type"]) !== "CommandExecution") return;
  const actionId = asString(item["id"]);
  if (!actionId) return;
  const existing = actions.get(actionId);
  if (!existing) return;
  const exit = asNumber(item["exit_code"]);
  if (exit !== undefined) {
    existing.exitCode = exit;
    existing.errored = exit !== 0;
  }
  const output = asString(item["aggregated_output"]);
  if (output && !existing.outputText) existing.outputText = output;
}

function parseToolOutcome(payload: Record<string, unknown>): { text: string; errored: boolean; exitCode?: number } {
  const metadata = asRecord(payload["metadata"]) ?? asRecord(payload["meta"]);
  const structuredExit =
    asNumber(payload["exit_code"]) ??
    asNumber(payload["exitCode"]) ??
    asNumber(metadata?.["exit_code"]) ??
    asNumber(metadata?.["exitCode"]);
  const output = payload["output"];
  const outputRecord = asRecord(output);
  const legacySuccess = asBooleanLike(outputRecord?.["success"]);
  const text = stringifyOutput(outputRecord?.["content"] ?? outputRecord?.["output"] ?? output);
  const parsedJson = tryParseJson(typeof output === "string" ? output : text);
  const jsonExit =
    asNumber(asRecord(parsedJson)?.["exit_code"]) ??
    asNumber(asRecord(parsedJson)?.["exitCode"]) ??
    asNumber(asRecord(asRecord(parsedJson)?.["metadata"])?.["exit_code"]);
  const textExit = exitCodeFromText(text);
  const exitCode = structuredExit ?? jsonExit ?? textExit;
  if (exitCode !== undefined) {
    return { text, errored: exitCode !== 0, exitCode };
  }
  if (legacySuccess !== undefined) {
    return { text, errored: !legacySuccess };
  }
  if (asBooleanLike(payload["success"]) === false) {
    return { text, errored: true };
  }
  return { text, errored: false };
}

function asBooleanLike(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  return undefined;
}

function exitCodeFromText(text: string): number | undefined {
  const match =
    text.match(/Exit code:\s*(-?\d+)/i) ??
    text.match(/Process exited with code\s+(-?\d+)/i) ??
    text.match(/exited with code\s+(-?\d+)/i);
  return match ? Number(match[1]) : undefined;
}

function childIdFromSpawnOutput(value: unknown): string | undefined {
  if (typeof value === "string") {
    const parsed = tryParseJson(value);
    const fromJson = asString(asRecord(parsed)?.["agent_id"]) ?? asString(asRecord(parsed)?.["thread_id"]);
    if (fromJson) return fromJson;
    const match = value.match(/"agent_id"\s*:\s*"([^"]+)"/);
    return match?.[1];
  }
  const record = asRecord(value);
  return asString(record?.["agent_id"]) ?? asString(record?.["thread_id"]);
}

function isSubagentSource(source: unknown): boolean {
  if (source === "subagent") return true;
  const obj = asRecord(source);
  return Boolean(obj && "subagent" in obj);
}

function parentFromSource(source: unknown): string | undefined {
  const obj = asRecord(source);
  const sub = obj?.["subagent"];
  if (typeof sub === "string") return undefined;
  const subObj = asRecord(sub);
  const spawn = asRecord(subObj?.["thread_spawn"]);
  return asString(spawn?.["parent_thread_id"]);
}

function contentItemsToText(content: unknown): string {
  if (typeof content === "string") return content;
  const items = asArray(content) ?? [];
  return items
    .map((item) => {
      if (typeof item === "string") return item;
      const rec = asRecord(item);
      return asString(rec?.["text"]) ?? "";
    })
    .filter(Boolean)
    .join("\n");
}

function reasoningText(payload: Record<string, unknown>): string {
  const summary = asArray(payload["summary"]) ?? [];
  const fromSummary = summary
    .map((item) => asString(asRecord(item)?.["text"]) ?? "")
    .filter(Boolean)
    .join("\n");
  if (fromSummary) return fromSummary;
  return contentItemsToText(payload["content"]);
}

function parseArgs(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return asRecord(parsed) ?? { raw: value };
    } catch {
      return { raw: value };
    }
  }
  return asRecord(value) ?? {};
}

function stringifyOutput(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function metricsFromCodex(usage: Record<string, unknown> | undefined): Metrics | undefined {
  if (!usage) return undefined;
  return {
    inputTokens: asNumber(usage["input_tokens"]),
    outputTokens: asNumber(usage["output_tokens"]),
    cacheReadTokens: asNumber(usage["cached_input_tokens"]),
    cacheWriteTokens: asNumber(usage["cache_write_input_tokens"]),
    reasoningTokens: asNumber(usage["reasoning_output_tokens"]),
  };
}

function addMetrics(a: Metrics | undefined, b: Metrics): Metrics {
  if (!a) return { ...b };
  return {
    inputTokens: (a.inputTokens ?? 0) + (b.inputTokens ?? 0),
    outputTokens: (a.outputTokens ?? 0) + (b.outputTokens ?? 0),
    cacheReadTokens: sumOptional(a.cacheReadTokens, b.cacheReadTokens),
    cacheWriteTokens: sumOptional(a.cacheWriteTokens, b.cacheWriteTokens),
    reasoningTokens: sumOptional(a.reasoningTokens, b.reasoningTokens),
  };
}

function sumOptional(a?: number, b?: number): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  return (a ?? 0) + (b ?? 0);
}

function metricsClose(a: Metrics, b: Metrics): boolean {
  return (a.inputTokens ?? 0) === (b.inputTokens ?? 0) && (a.outputTokens ?? 0) === (b.outputTokens ?? 0);
}

function mergeDiagnostics(
  base: SessionDiagnostics | undefined,
  extra: SessionDiagnostics[],
): SessionDiagnostics {
  const out: SessionDiagnostics = {
    tornFinalLine: Boolean(base?.tornFinalLine),
    skippedBlank: base?.skippedBlank ?? 0,
    skippedMalformed: base?.skippedMalformed ?? 0,
    warnings: [...(base?.warnings ?? [])],
  };
  for (const item of extra) {
    out.tornFinalLine = out.tornFinalLine || item.tornFinalLine;
    out.skippedBlank += item.skippedBlank;
    out.skippedMalformed += item.skippedMalformed;
    out.warnings.push(...item.warnings);
  }
  return out;
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function basenameId(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.jsonl(?:\.zst)?$/i, "");
}
