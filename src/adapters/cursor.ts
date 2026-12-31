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

export interface CursorParseInput {
  path: string;
  text: string;
  subagents?: Array<{ path: string; text: string }>;
}

interface CursorMessage {
  role: string;
  text: string;
  reasoning?: string;
  actions: NormalizedAction[];
  metrics?: Metrics;
  model?: string;
  timestamp?: string;
  eventId?: string;
  stopReason?: string;
  status?: string;
}

const USER_HEADING = /^(?:#{1,3}\s+|\*{1,2}|_\*{1,2})?(user|human)(?:\*{1,2}|\*{1,2}_)?\s*$/i;
const ASSISTANT_HEADING =
  /^(?:#{1,3}\s+|\*{1,2}|_\*{1,2})?(assistant|cursor|agent|composer)(?:\*{1,2}|\*{1,2}_)?\s*$/i;
const TOOL_HEADING = /^(?:#{1,3}\s+)?tool(?:\s+call)?:\s*(.+)$/i;
const USER_QUERY = /<user_query>([\s\S]*?)<\/user_query>/i;

/**
 * Cursor exports TraceKit accepts:
 * - Agent transcript JSONL (`role` + `message.content` blocks, optional `turn_ended`)
 * - Composer / cursor-history JSON (`messages`, `conversation`, or `bubbles`)
 * - Markdown chat exports with User/Assistant headings
 *
 * Transcripts often omit tool results, timestamps, and token usage. Those fields
 * are mapped when an export includes them. Parsing never contacts Cursor cloud.
 */
export function parseCursorSession(input: CursorParseInput): NormalizedSession {
  const diagnostics: SessionDiagnostics = {
    tornFinalLine: false,
    skippedBlank: 0,
    skippedMalformed: 0,
    warnings: [],
  };
  const detected = detectCursorFormat(input.text);
  const parsed =
    detected === "jsonl"
      ? parseCursorJsonl(input, diagnostics)
      : detected === "json"
        ? parseCursorJson(input, diagnostics)
        : parseCursorMarkdown(input, diagnostics);

  const trajectories = [parsed.trajectory];
  for (const sub of input.subagents ?? []) {
    const child = parseCursorSession({ path: sub.path, text: sub.text });
    const childTraj = child.trajectories[0];
    if (!childTraj) continue;
    childTraj.sessionId = parsed.sessionId;
    childTraj.parentTrajectoryId = parsed.trajectory.trajectoryId;
    childTraj.parentReason = "subagent";
    childTraj.parentStepsExcluded = true;
    const spawn = findSpawn(parsed.trajectory, childTraj);
    if (spawn) {
      childTraj.parentStepId = spawn.stepId;
      spawn.action.childTrajectoryId = childTraj.trajectoryId;
      spawn.action.canonicalType = "subagent";
    }
    parsed.trajectory.childTrajectoryIds = [
      ...(parsed.trajectory.childTrajectoryIds ?? []),
      childTraj.trajectoryId,
    ];
    trajectories.push(childTraj);
    if (child.diagnostics) {
      diagnostics.warnings.push(...child.diagnostics.warnings);
      diagnostics.skippedMalformed += child.diagnostics.skippedMalformed;
      diagnostics.skippedBlank += child.diagnostics.skippedBlank;
      diagnostics.tornFinalLine = diagnostics.tornFinalLine || child.diagnostics.tornFinalLine;
    }
  }

  return {
    sessionId: parsed.sessionId,
    harness: "cursor",
    cwd: parsed.cwd,
    sourcePath: input.path,
    trajectories,
    diagnostics,
  };
}

export function looksLikeCursorExport(text: string, path = ""): boolean {
  const normalized = path.replace(/\\/g, "/").toLowerCase();
  if (normalized.includes("/cursor/") || normalized.includes("agent-transcripts")) return true;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const value = JSON.parse(trimmed) as unknown;
      return isCursorJsonValue(value);
    } catch {
      return jsonlRecords(trimmed).some((record) => isCursorJsonlRecord(record));
    }
  }
  return looksLikeCursorMarkdown(trimmed);
}

function detectCursorFormat(text: string): "jsonl" | "json" | "markdown" {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const value = JSON.parse(trimmed) as unknown;
      if (isCursorJsonlRecord(value) || isBareCursorMessage(value)) return "jsonl";
      return "json";
    } catch {
      return "jsonl";
    }
  }
  const first = trimmed.split(/\r?\n/).find((line) => line.trim() !== "");
  if (first?.trim().startsWith("{")) return "jsonl";
  return "markdown";
}

function parseCursorJsonl(
  input: CursorParseInput,
  diagnostics: SessionDiagnostics,
): { sessionId: string; cwd?: string; trajectory: NormalizedTrajectory } {
  const parsed = parseCursorJsonlRecords(input.text);
  diagnostics.tornFinalLine = parsed.tornFinalLine;
  diagnostics.skippedBlank = parsed.skippedBlank;
  diagnostics.skippedMalformed = parsed.skippedMalformed;
  if (parsed.tornFinalLine) diagnostics.warnings.push(`torn final line in ${input.path}`);
  if (parsed.skippedMalformed > 0) {
    diagnostics.warnings.push(`${parsed.skippedMalformed} malformed line(s) skipped in ${input.path}`);
  }

  const messages: CursorMessage[] = [];
  let model: string | undefined;
  let cwd: string | undefined;
  let sessionId = fallbackSessionId(input.path);
  let status = "completed";
  let messageIndex = 0;

  for (const record of parsed.records) {
    const row = asRecord(record);
    if (!row) continue;
    sessionId = asString(row["sessionId"]) ?? asString(row["session_id"]) ?? sessionId;
    cwd = asString(row["cwd"]) ?? cwd;
    model = asString(row["model"]) ?? model;
    if (asString(row["type"]) === "turn_ended") {
      const turnStatus = asString(row["status"]) ?? "success";
      const error = asString(row["error"]);
      if (turnStatus === "error" || turnStatus === "aborted" || error) {
        status = /abort|cancel/i.test(`${turnStatus} ${error ?? ""}`) ? "cancelled" : "failed";
        const last = [...messages].reverse().find((item) => item.role === "assistant");
        if (last) {
          last.stopReason = status === "cancelled" ? "cancelled" : "error";
          if (error) last.text = last.text ? `${last.text}\n${error}` : error;
        }
      }
      continue;
    }
    const message = cursorMessageFromRecord(row, model, messageIndex);
    if (message) {
      messages.push(message);
      messageIndex += 1;
    }
  }

  return foldCursorMessages({
    path: input.path,
    sessionId,
    cwd,
    model,
    status,
    messages,
  });
}

function parseCursorJson(
  input: CursorParseInput,
  diagnostics: SessionDiagnostics,
): { sessionId: string; cwd?: string; trajectory: NormalizedTrajectory } {
  let value: unknown;
  try {
    value = JSON.parse(input.text);
  } catch (error) {
    throw new Error(`corrupt Cursor JSON export: ${input.path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const root = Array.isArray(value) ? { messages: value } : asRecord(value);
  if (!root) {
    diagnostics.skippedMalformed = 1;
    diagnostics.warnings.push(`unrecognized Cursor JSON export in ${input.path}`);
    return foldCursorMessages({
      path: input.path,
      sessionId: basenameId(input.path),
      messages: [],
    });
  }

  const sessionId =
    asString(root["session_id"]) ??
    asString(root["sessionId"]) ??
    asString(root["composerId"]) ??
    asString(root["id"]) ??
    fallbackSessionId(input.path);
  const cwd = asString(root["cwd"]) ?? asString(root["workspace"]) ?? asString(asRecord(root["metadata"])?.["workspace"]);
  const model =
    asString(root["model"]) ??
    asString(asRecord(root["metadata"])?.["model"]) ??
    asString(asRecord(root["agent"])?.["model_name"]);
  const usage = metricsFromUnknown(asRecord(root["usage"]) ?? asRecord(root["metrics"]));
  const rawMessages =
    asArray(root["messages"]) ??
    asArray(root["conversation"]) ??
    asArray(root["bubbles"]) ??
    asArray(asRecord(root["data"])?.["messages"]) ??
    (asString(root["role"]) ? [root] : []);
  const messages = rawMessages
    .map((item, index) => cursorMessageFromUnknown(item, model, index))
    .filter((item): item is CursorMessage => Boolean(item));
  attachToolResults(messages, rawMessages);
  if (usage && messages.length > 0) {
    const lastAgent = [...messages].reverse().find((item) => item.role === "assistant");
    if (lastAgent && !lastAgent.metrics) lastAgent.metrics = usage;
  }
  const status = asString(root["status"]) ?? "completed";
  return foldCursorMessages({ path: input.path, sessionId, cwd, model, status, messages });
}

function parseCursorMarkdown(
  input: CursorParseInput,
  diagnostics: SessionDiagnostics,
): { sessionId: string; cwd?: string; trajectory: NormalizedTrajectory } {
  const { meta, body } = splitFrontMatter(input.text);
  const sessionId = meta["session_id"] ?? meta["sessionId"] ?? fallbackSessionId(input.path);
  const cwd = meta["cwd"] ?? meta["workspace"];
  const model = meta["model"];
  const messages: CursorMessage[] = [];
  let current: CursorMessage | undefined;
  let pendingTool: { name: string; args: Record<string, unknown>; output: string[] } | undefined;
  let nextAction = 0;

  const flushTool = () => {
    if (!pendingTool || !current) {
      pendingTool = undefined;
      return;
    }
    nextAction += 1;
    const action = fillAction({
      actionId: `md-${nextAction}`,
      name: pendingTool.name,
      arguments: pendingTool.args,
      outputText: pendingTool.output.join("\n").trim(),
      errored: /enoent|error|failed|not found/i.test(pendingTool.output.join("\n")),
    });
    current.actions.push(action);
    pendingTool = undefined;
  };

  for (const line of body.split(/\r?\n/)) {
    if (USER_HEADING.test(line.trim())) {
      flushTool();
      current = { role: "user", text: "", actions: [] };
      messages.push(current);
      continue;
    }
    if (ASSISTANT_HEADING.test(line.trim())) {
      flushTool();
      current = { role: "assistant", text: "", actions: [], model };
      messages.push(current);
      continue;
    }
    const tool = line.trim().match(TOOL_HEADING);
    if (tool?.[1] && current?.role === "assistant") {
      flushTool();
      pendingTool = { name: tool[1].trim(), args: {}, output: [] };
      continue;
    }
    if (pendingTool) {
      const arg = line.match(/^(path|file_path|command|pattern|query|url):\s*(.+)$/i);
      if (arg?.[1] && arg[2]) pendingTool.args[arg[1]] = arg[2].trim();
      else pendingTool.output.push(line);
      continue;
    }
    if (current) current.text = current.text ? `${current.text}\n${line}` : line;
  }
  flushTool();
  for (const message of messages) message.text = message.text.trim();
  if (messages.length === 0) {
    diagnostics.warnings.push(`no User/Assistant headings found in ${input.path}`);
  }
  return foldCursorMessages({
    path: input.path,
    sessionId,
    cwd,
    model,
    messages: messages.filter((item) => item.text || item.actions.length > 0),
  });
}

function foldCursorMessages(args: {
  path: string;
  sessionId: string;
  cwd?: string;
  model?: string;
  status?: string;
  messages: CursorMessage[];
}): { sessionId: string; cwd?: string; trajectory: NormalizedTrajectory } {
  uniquifyActionIds(args.messages);
  const steps: NormalizedStep[] = [];
  let stepId = 0;
  let model = args.model;
  for (const message of args.messages) {
    stepId += 1;
    model = message.model ?? model;
    const source = message.role === "user" ? "user" : message.role === "system" ? "system" : "agent";
    const text = source === "user" ? extractUserText(message.text) : message.text;
    steps.push({
      stepId,
      source,
      text,
      reasoning: message.reasoning,
      actions: message.actions,
      metrics: message.metrics,
      model: source === "agent" ? model : undefined,
      stopReason: message.stopReason ?? (message.actions.length > 0 ? "tools" : source === "agent" ? "completed" : undefined),
      startTime: message.timestamp,
      endTime: message.timestamp,
      eventIds: message.eventId ? [message.eventId] : undefined,
    });
  }
  const last = steps[steps.length - 1];
  let status = args.status ?? "completed";
  if (last?.stopReason === "cancelled") status = "cancelled";
  if (last?.stopReason === "error") status = "failed";
  if (last?.source === "user" && status === "completed") status = "running";

  return {
    sessionId: args.sessionId,
    cwd: args.cwd,
    trajectory: {
      trajectoryId: args.sessionId,
      sessionId: args.sessionId,
      harness: "cursor",
      cwd: args.cwd,
      model,
      agentName: "cursor",
      steps,
      status,
      sourcePath: args.path,
      startTime: steps[0]?.startTime,
      endTime: steps[steps.length - 1]?.endTime,
    },
  };
}

function cursorMessageFromRecord(
  row: Record<string, unknown>,
  fallbackModel: string | undefined,
  index: number,
): CursorMessage | undefined {
  const role = asString(row["role"]) ?? asString(asRecord(row["message"])?.["role"]);
  if (!role) return undefined;
  const message = asRecord(row["message"]) ?? row;
  return cursorMessageFromUnknown(
    { ...message, role, timestamp: row["timestamp"] ?? message["timestamp"] },
    fallbackModel,
    index,
  );
}

function cursorMessageFromUnknown(value: unknown, fallbackModel: string | undefined, index: number): CursorMessage | undefined {
  const row = asRecord(value);
  if (!row) return undefined;
  const bubbleType = asNumber(row["type"]);
  const role =
    asString(row["role"]) ??
    (bubbleType === 1 ? "user" : bubbleType === 2 ? "assistant" : undefined) ??
    (asString(row["from"]) === "human" ? "user" : asString(row["from"]) === "gpt" ? "assistant" : undefined);
  if (!role) return undefined;
  if (role === "tool") return undefined;

  const content = row["content"] ?? row["text"] ?? row["value"] ?? row["richText"];
  const extracted = extractContent(content);
  const toolCalls = asArray(row["tool_calls"]) ?? asArray(row["toolCalls"]) ?? [];
  const actions: NormalizedAction[] = [...extracted.actions];
  toolCalls.forEach((call, callIndex) => {
    const action = actionFromToolCall(call, `call-${index}-${callIndex}`);
    if (action) actions.push(action);
  });

  return {
    role: role === "human" ? "user" : role,
    text: extracted.text,
    reasoning: extracted.reasoning,
    actions,
    metrics: metricsFromUnknown(asRecord(row["usage"]) ?? asRecord(row["metrics"])),
    model: asString(row["model"]) ?? fallbackModel,
    timestamp: asString(row["timestamp"]) ?? asString(row["createdAt"]),
    eventId: asString(row["id"]) ?? asString(row["bubbleId"]),
  };
}

function attachToolResults(messages: CursorMessage[], rawMessages: unknown[]): void {
  const pending = new Map<string, NormalizedAction>();
  for (const message of messages) {
    for (const action of message.actions) pending.set(action.actionId, action);
  }
  for (const item of rawMessages) {
    const row = asRecord(item);
    if (!row) continue;
    const role = asString(row["role"]);
    if (role !== "tool") continue;
    const actionId = asString(row["tool_call_id"]) ?? asString(row["toolCallId"]) ?? asString(row["id"]);
    if (!actionId) continue;
    const action = pending.get(actionId);
    if (!action) continue;
    action.outputText = contentToText(row["content"] ?? row["output"] ?? row["result"]);
    const status = asString(row["status"]);
    action.errored =
      asBoolean(row["is_error"]) ??
      asBoolean(row["isError"]) ??
      (status === "error" || status === "failed");
    const exitCode = asNumber(row["exit_code"]) ?? asNumber(row["exitCode"]);
    if (exitCode !== undefined) {
      action.exitCode = exitCode;
      if (exitCode !== 0) action.errored = true;
    }
  }
}

function extractContent(content: unknown): { text: string; reasoning?: string; actions: NormalizedAction[] } {
  if (typeof content === "string") return { text: content, actions: [] };
  const blocks = asArray(content) ?? [];
  const texts: string[] = [];
  const reasoning: string[] = [];
  const actions: NormalizedAction[] = [];
  blocks.forEach((block, index) => {
    if (typeof block === "string") {
      texts.push(block);
      return;
    }
    const part = asRecord(block);
    if (!part) return;
    const type = asString(part["type"]);
    if (type === "thinking" || type === "reasoning") {
      const value = asString(part["thinking"]) ?? asString(part["text"]) ?? asString(part["reasoning"]);
      if (value) reasoning.push(value);
      return;
    }
    if (type === "tool_use" || type === "tool_call" || type === "toolCall") {
      const action = actionFromToolCall(part, `tool-${index}`);
      if (action) actions.push(action);
      return;
    }
    if (type === "tool_result") {
      return;
    }
    const text = asString(part["text"]);
    if (text) texts.push(text);
  });
  return {
    text: texts.join("\n"),
    reasoning: reasoning.length > 0 ? reasoning.join("\n") : undefined,
    actions,
  };
}

function actionFromToolCall(value: unknown, fallbackId: string): NormalizedAction | undefined {
  const row = asRecord(value);
  if (!row) return undefined;
  const fn = asRecord(row["function"]);
  const name = asString(row["name"]) ?? asString(fn?.["name"]) ?? asString(row["toolName"]) ?? "unknown";
  const actionId =
    asString(row["id"]) ?? asString(row["tool_call_id"]) ?? asString(row["toolCallId"]) ?? fallbackId;
  const rawArgs = row["arguments"] ?? row["input"] ?? fn?.["arguments"] ?? {};
  const args = parseArguments(rawArgs);
  return fillAction({
    actionId,
    name,
    arguments: args,
    outputText: contentToText(row["output"] ?? row["result"] ?? ""),
    errored: asBoolean(row["errored"]) ?? asBoolean(row["is_error"]) ?? false,
    exitCode: asNumber(row["exit_code"]) ?? asNumber(row["exitCode"]),
  });
}

function parseArguments(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return asRecord(JSON.parse(value)) ?? { value };
    } catch {
      return { value };
    }
  }
  return asRecord(value) ?? {};
}

function extractUserText(text: string): string {
  const match = text.match(USER_QUERY);
  if (match?.[1]) return match[1].trim();
  return text.trim();
}

function findSpawn(
  parent: NormalizedTrajectory,
  child: NormalizedTrajectory,
): { stepId: number; action: NormalizedAction } | undefined {
  const prompt = child.steps.find((step) => step.source === "user")?.text.trim();
  for (const step of parent.steps) {
    for (const action of step.actions) {
      if (action.canonicalType !== "subagent" && action.name.toLowerCase() !== "task") continue;
      const spawnPrompt = asString(action.arguments["prompt"]) ?? asString(action.arguments["description"]);
      if (!prompt || !spawnPrompt || spawnPrompt.trim() === prompt || prompt.includes(spawnPrompt.trim())) {
        return { stepId: step.stepId, action };
      }
    }
  }
  return undefined;
}

function metricsFromUnknown(usage: Record<string, unknown> | undefined): Metrics | undefined {
  if (!usage) return undefined;
  const cacheRead = asNumber(usage["cache_read_tokens"]) ?? asNumber(usage["cacheReadTokens"]) ?? asNumber(usage["cached_tokens"]);
  const cacheWrite =
    asNumber(usage["cache_write_tokens"]) ?? asNumber(usage["cacheWriteTokens"]) ?? asNumber(usage["cache_creation_input_tokens"]);
  const input =
    asNumber(usage["input_tokens"]) ??
    asNumber(usage["inputTokens"]) ??
    asNumber(usage["prompt_tokens"]) ??
    asNumber(usage["input"]);
  const output =
    asNumber(usage["output_tokens"]) ??
    asNumber(usage["outputTokens"]) ??
    asNumber(usage["completion_tokens"]) ??
    asNumber(usage["output"]);
  const cost = asNumber(usage["cost_usd"]) ?? asNumber(usage["costUsd"]) ?? asNumber(asRecord(usage["cost"])?.["total"]);
  if (input === undefined && output === undefined && cost === undefined && cacheRead === undefined) return undefined;
  const inclusiveInput =
    input !== undefined ? input + (usage["prompt_tokens"] === undefined ? (cacheRead ?? 0) + (cacheWrite ?? 0) : 0) : undefined;
  return {
    inputTokens: inclusiveInput ?? (cacheRead !== undefined || cacheWrite !== undefined ? (cacheRead ?? 0) + (cacheWrite ?? 0) : undefined),
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    reasoningTokens: asNumber(usage["reasoning_tokens"]) ?? asNumber(usage["reasoning"]),
    costUsd: cost,
    costSource: cost !== undefined ? "reported" : undefined,
  };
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

function splitFrontMatter(text: string): { meta: Record<string, string>; body: string } {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const parsed = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (parsed?.[1]) meta[parsed[1]] = parsed[2]!.replace(/^["']|["']$/g, "");
  }
  return { meta, body: match[2] ?? "" };
}

function isCursorJsonValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => isCursorJsonValue(item));
  const row = asRecord(value);
  if (!row) return false;
  const messages = asArray(row["messages"]) ?? asArray(row["conversation"]) ?? asArray(row["bubbles"]);
  if (messages) {
    if (messages.some((item) => isDevinFlatToolCall(item)) && !messages.some((item) => isCursorStyleToolCall(item))) {
      return false;
    }
    return true;
  }
  if (asString(row["composerId"]) || asString(row["schema"])?.includes("cursor")) return true;
  return isCursorJsonlRecord(row) || isBareCursorMessage(row);
}

function isCursorJsonlRecord(value: unknown): boolean {
  const row = asRecord(value);
  if (!row) return false;
  if (asString(row["type"]) === "turn_ended") return true;
  const role = asString(row["role"]);
  const message = asRecord(row["message"]);
  if ((role === "user" || role === "assistant") && message && (message["content"] !== undefined || message["role"])) {
    return row["sessionId"] === undefined && row["parentUuid"] === undefined && row["type"] !== "session";
  }
  return false;
}

function looksLikeCursorMarkdown(text: string): boolean {
  return /(?:^|\n)(?:#{1,3}\s+|\*{1,2}|_\*{1,2})?(?:user|assistant|cursor)(?:\*{1,2}|\*{1,2}_)?\s*$/im.test(text);
}

function isBareCursorMessage(value: unknown): boolean {
  const row = asRecord(value);
  if (!row) return false;
  const role = asString(row["role"]);
  return (role === "user" || role === "assistant" || role === "system") && row["message"] === undefined && row["content"] !== undefined
    ? Array.isArray(row["content"]) || asArray(row["tool_calls"])?.some((call) => asRecord(call)?.["function"]) === true
    : false;
}

function isDevinFlatToolCall(value: unknown): boolean {
  const row = asRecord(value);
  const first = asRecord(asArray(row?.["tool_calls"])?.[0]);
  return Boolean(first && (first["name"] !== undefined || first["function_name"] !== undefined) && first["function"] === undefined);
}

function isCursorStyleToolCall(value: unknown): boolean {
  const first = asRecord(asArray(asRecord(value)?.["tool_calls"])?.[0]);
  return Boolean(first?.["function"]);
}

function uniquifyActionIds(messages: CursorMessage[]): void {
  const seen = new Set<string>();
  let next = 0;
  for (const message of messages) {
    for (const action of message.actions) {
      if (!action.actionId || seen.has(action.actionId)) {
        do {
          next += 1;
          action.actionId = `cursor-${next}`;
        } while (seen.has(action.actionId));
      }
      seen.add(action.actionId);
    }
  }
}

function parseCursorJsonlRecords(text: string): {
  records: unknown[];
  tornFinalLine: boolean;
  skippedBlank: number;
  skippedMalformed: number;
} {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      const value = JSON.parse(trimmed) as unknown;
      if (isCursorJsonlRecord(value) || isBareCursorMessage(value) || asString(asRecord(value)?.["role"])) {
        return { records: [value], tornFinalLine: false, skippedBlank: 0, skippedMalformed: 0 };
      }
    } catch {
      // Fall through to line-oriented JSONL parsing.
    }
  }
  return parseJsonl(text, { tolerateTornFinalLine: true });
}

function jsonlRecords(text: string): unknown[] {
  const records: unknown[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      // Ignore a torn or malformed line while sniffing.
    }
  }
  return records;
}

function fallbackSessionId(path: string): string {
  const base = basenameId(path).replace(/[^A-Za-z0-9._-]+/g, "_") || "session";
  return `${base}-${stablePathHash(path)}`;
}

function basenameId(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.(jsonl|json|md|txt)$/i, "");
}

function stablePathHash(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}
