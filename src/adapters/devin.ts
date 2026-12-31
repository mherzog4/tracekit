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

export interface DevinParseInput {
  path: string;
  text: string;
}

interface PendingAction {
  action: NormalizedAction;
}

/**
 * Devin exports TraceKit accepts:
 * - Official `devin --export` ATIF v1.x JSON (`schema_version`, `steps[]`)
 * - Local CLI transcripts with the same ATIF shape
 * - Chat-message JSON / JSONL (`role`, `tool_calls`, `tool_call_id`)
 *
 * Parsing is local and file-based. TraceKit does not call Devin cloud APIs.
 */
export function parseDevinSession(input: DevinParseInput): NormalizedSession {
  const diagnostics: SessionDiagnostics = {
    tornFinalLine: false,
    skippedBlank: 0,
    skippedMalformed: 0,
    warnings: [],
  };
  const trimmed = input.text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const value = JSON.parse(trimmed) as unknown;
      if (looksLikeDevinAtif(value)) return parseDevinAtif(input, value, diagnostics);
      const messages = Array.isArray(value)
        ? value
        : messagesFromObject(value).length > 0
          ? messagesFromObject(value)
          : isDevinChatRecord(value)
            ? [value]
            : [];
      return parseDevinMessages(input, messages, diagnostics);
    } catch (error) {
      if (!trimmed.includes("\n{") && !trimmed.includes("\n[")) {
        throw new Error(
          `corrupt Devin export: ${input.path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  return parseDevinJsonl(input, diagnostics);
}

export function looksLikeDevinExport(text: string, path = ""): boolean {
  const normalized = path.replace(/\\/g, "/").toLowerCase();
  if (normalized.includes("/devin/") || /\/transcripts\/[^/]+\.json$/.test(normalized)) return true;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const value = JSON.parse(trimmed) as unknown;
      if (looksLikeDevinAtif(value)) return true;
      const messages = Array.isArray(value)
        ? value
        : messagesFromObject(value).length > 0
          ? messagesFromObject(value)
          : isDevinChatRecord(value)
            ? [value]
            : [];
      return messages.some((item) => isDevinChatMessage(item)) && !messages.some((item) => isCursorStyleToolCall(item));
    } catch {
      const records = jsonlRecords(trimmed);
      return records.some((item) => isDevinChatMessage(item)) && !records.some((item) => isCursorStyleToolCall(item));
    }
  }
  return false;
}

function parseDevinAtif(
  input: DevinParseInput,
  value: unknown,
  diagnostics: SessionDiagnostics,
): NormalizedSession {
  const root = asRecord(value) ?? {};
  const agent = asRecord(root["agent"]);
  const sessionId = asString(root["session_id"]) ?? asString(root["sessionId"]) ?? basenameId(input.path);
  const cwd =
    asString(root["cwd"]) ??
    asString(asRecord(root["extra"])?.["cwd"]) ??
    asString(asRecord(agent?.["extra"])?.["working_directory"]) ??
    asString(asRecord(agent?.["extra"])?.["cwd"]);
  const model = asString(agent?.["model_name"]) ?? asString(agent?.["name"]);
  const stepsIn = asArray(root["steps"]) ?? [];
  const steps: NormalizedStep[] = [];
  let stepId = 0;
  let status = "completed";
  const children: NormalizedTrajectory[] = [];

  for (const raw of stepsIn) {
    const step = asRecord(raw);
    if (!step) {
      diagnostics.skippedMalformed += 1;
      continue;
    }
    const source = mapSource(asString(step["source"]));
    const timestamp = asString(step["timestamp"]) ?? asString(asRecord(step["metadata"])?.["created_at"]);
    const text = contentToText(step["message"] ?? step["content"]);
    const actions: NormalizedAction[] = [];
    const observations = observationMap(step);
    for (const [index, call] of (asArray(step["tool_calls"]) ?? []).entries()) {
      const action = actionFromDevinCall(call, `call-${stepId + 1}-${index}`, observations);
      if (!action) continue;
      actions.push(action);
      const childRef = observations.refs.get(action.actionId);
      if (childRef) {
        action.childTrajectoryId = childRef;
        action.canonicalType = "subagent";
      }
    }
    const reasoning = asString(step["reasoning"]) ?? asString(step["reasoning_content"]);
    const metrics = metricsFromDevin(step);
    const modelName =
      asString(step["model_name"]) ??
      asString(asRecord(step["metadata"])?.["generation_model"]) ??
      asString(asRecord(step["extra"])?.["generation_model"]) ??
      model;
    stepId += 1;
    const stopReason = actions.length > 0 ? "tools" : source === "agent" ? "completed" : undefined;
    steps.push({
      stepId,
      source,
      text,
      reasoning,
      actions,
      metrics,
      model: source === "agent" ? modelName : undefined,
      stopReason,
      startTime: timestamp,
      endTime: timestamp,
    });
    if (source === "agent" && /abort|cancel/i.test(text) && actions.length === 0) {
      status = "cancelled";
    }
  }

  const extraStatus = asString(root["status"]) ?? asString(asRecord(root["extra"])?.["status"]);
  if (extraStatus === "cancelled" || extraStatus === "canceled") status = "cancelled";
  if (extraStatus === "failed" || extraStatus === "error") status = "failed";
  if (steps[steps.length - 1]?.source === "user" && status === "completed") status = "running";

  const trajectory: NormalizedTrajectory = {
    trajectoryId: sessionId,
    sessionId,
    harness: "devin",
    cwd,
    model: asString(agent?.["model_name"]) ?? model,
    agentName: asString(agent?.["name"]) ?? "devin",
    steps,
    status,
    sourcePath: input.path,
    startTime: steps[0]?.startTime,
    endTime: steps[steps.length - 1]?.endTime,
  };

  return {
    sessionId,
    harness: "devin",
    cwd,
    sourcePath: input.path,
    trajectories: [trajectory, ...children],
    diagnostics,
  };
}

function parseDevinJsonl(input: DevinParseInput, diagnostics: SessionDiagnostics): NormalizedSession {
  const parsed = parseJsonl(input.text, { tolerateTornFinalLine: true });
  diagnostics.tornFinalLine = parsed.tornFinalLine;
  diagnostics.skippedBlank = parsed.skippedBlank;
  diagnostics.skippedMalformed = parsed.skippedMalformed;
  if (parsed.tornFinalLine) diagnostics.warnings.push(`torn final line in ${input.path}`);
  if (parsed.skippedMalformed > 0) {
    diagnostics.warnings.push(`${parsed.skippedMalformed} malformed line(s) skipped in ${input.path}`);
  }
  return parseDevinMessages(input, parsed.records, diagnostics);
}

function parseDevinMessages(
  input: DevinParseInput,
  records: unknown[],
  diagnostics: SessionDiagnostics,
): NormalizedSession {
  const sessionId =
    records.map((record) => asString(asRecord(record)?.["session_id"]) ?? asString(asRecord(record)?.["sessionId"])).find(Boolean) ??
    fallbackSessionId(input.path);
  const steps: NormalizedStep[] = [];
  const pending = new Map<string, PendingAction>();
  let stepId = 0;
  let model: string | undefined;
  let cwd: string | undefined;
  let status = "completed";
  let current: NormalizedStep | undefined;

  const open = (source: NormalizedStep["source"], timestamp?: string): NormalizedStep => {
    stepId += 1;
    current = { stepId, source, text: "", actions: [], startTime: timestamp, endTime: timestamp, model };
    steps.push(current);
    return current;
  };

  for (const record of records) {
    const row = asRecord(record);
    if (!row) continue;
    const chat = asRecord(row["chat_message"]) ?? row;
    cwd = asString(row["cwd"]) ?? asString(chat["cwd"]) ?? cwd;
    model = asString(chat["model"]) ?? asString(row["model"]) ?? model;
    const role = asString(chat["role"]);
    const timestamp = asString(row["timestamp"]) ?? asString(asRecord(chat["metadata"])?.["created_at"]);
    if (role === "user") {
      current = undefined;
      status = "running";
      const step = open("user", timestamp);
      step.text = contentToText(chat["content"]);
      current = undefined;
      continue;
    }
    if (role === "system") {
      current = undefined;
      const step = open("system", timestamp);
      step.text = contentToText(chat["content"]);
      current = undefined;
      continue;
    }
    if (role === "assistant") {
      current = open("agent", timestamp);
      current.model = model;
      current.text = contentToText(chat["content"]);
      current.reasoning = asString(chat["thinking"]) ?? asString(chat["reasoning"]);
      current.metrics = metricsFromDevin(chat) ?? metricsFromDevin(row);
      for (const [index, call] of (asArray(chat["tool_calls"]) ?? []).entries()) {
        const action = actionFromDevinCall(call, `call-${current.stepId}-${index}`, {
          outputs: new Map(),
          refs: new Map(),
          errors: new Map(),
        });
        if (!action) continue;
        current.actions.push(action);
        pending.set(action.actionId, { action });
        current.stopReason = "tools";
      }
      if (current.actions.length === 0) current.stopReason = "completed";
      continue;
    }
    if (role === "tool") {
      const actionId = asString(chat["tool_call_id"]) ?? asString(chat["toolCallId"]) ?? "";
      const existing = pending.get(actionId);
      const text = contentToText(chat["content"]);
      if (existing) {
        existing.action.outputText = text;
        existing.action.errored = toolErrored(chat, text);
        const exitCode = exitCodeFrom(chat, text);
        if (exitCode !== undefined) {
          existing.action.exitCode = exitCode;
          if (exitCode !== 0) existing.action.errored = true;
        }
      }
      if (current) current.endTime = timestamp ?? current.endTime;
    }
  }

  if (status === "running" && steps[steps.length - 1]?.source === "agent" && steps[steps.length - 1]?.stopReason === "completed") {
    status = "completed";
  }

  return {
    sessionId,
    harness: "devin",
    cwd,
    sourcePath: input.path,
    trajectories: [
      {
        trajectoryId: sessionId,
        sessionId,
        harness: "devin",
        cwd,
        model,
        agentName: "devin",
        steps,
        status,
        sourcePath: input.path,
        startTime: steps[0]?.startTime,
        endTime: steps[steps.length - 1]?.endTime,
      },
    ],
    diagnostics,
  };
}

function actionFromDevinCall(
  value: unknown,
  fallbackId: string,
  observations: { outputs: Map<string, string>; refs: Map<string, string>; errors: Map<string, boolean> },
): NormalizedAction | undefined {
  const row = asRecord(value);
  if (!row) return undefined;
  const fn = asRecord(row["function"]);
  const name = asString(row["function_name"]) ?? asString(row["name"]) ?? asString(fn?.["name"]) ?? "unknown";
  const actionId = asString(row["tool_call_id"]) ?? asString(row["id"]) ?? asString(row["call_id"]) ?? fallbackId;
  const args = parseArguments(row["arguments"] ?? fn?.["arguments"] ?? {});
  const outputText = observations.outputs.get(actionId) ?? "";
  const extra = asRecord(row["extra"]);
  const exitCode = asNumber(extra?.["exit_code"]) ?? asNumber(row["exit_code"]) ?? exitCodeFrom(extra ?? {}, outputText);
  const errored =
    observations.errors.get(actionId) ??
    asBoolean(extra?.["is_error"]) ??
    asBoolean(row["errored"]) ??
    (exitCode !== undefined ? exitCode !== 0 : looksLikeError(outputText));
  return fillAction({
    actionId,
    name,
    arguments: args,
    outputText,
    errored,
    exitCode,
  });
}

function observationMap(step: Record<string, unknown>): {
  outputs: Map<string, string>;
  refs: Map<string, string>;
  errors: Map<string, boolean>;
} {
  const outputs = new Map<string, string>();
  const refs = new Map<string, string>();
  const errors = new Map<string, boolean>();
  const observation = asRecord(step["observation"]);
  for (const result of asArray(observation?.["results"]) ?? []) {
    const row = asRecord(result);
    if (!row) continue;
    const callId = asString(row["source_call_id"]) ?? asString(row["tool_call_id"]);
    if (!callId) continue;
    const text = contentToText(row["content"]);
    outputs.set(callId, text);
    const extra = asRecord(row["extra"]);
    errors.set(callId, toolErrored(extra ?? row, text));
    const sub = asArray(row["subagent_trajectory_ref"])?.[0];
    const ref = asRecord(sub);
    const trajectoryId = asString(ref?.["trajectory_id"]) ?? asString(ref?.["session_id"]) ?? asString(sub);
    if (trajectoryId) refs.set(callId, trajectoryId);
  }
  return { outputs, refs, errors };
}

function metricsFromDevin(step: Record<string, unknown>): Metrics | undefined {
  const metrics = asRecord(step["metrics"]);
  const metadataMetrics = asRecord(asRecord(step["metadata"])?.["metrics"]);
  const source = metrics ?? metadataMetrics;
  if (!source) return undefined;
  const extra = asRecord(source["extra"]) ?? asRecord(metadataMetrics?.["extra"]);
  const prompt = asNumber(source["prompt_tokens"]);
  const cached =
    asNumber(source["cached_tokens"]) ??
    asNumber(source["cache_read_tokens"]) ??
    asNumber(metadataMetrics?.["cache_read_tokens"]);
  const cacheWrite =
    asNumber(extra?.["cache_creation_input_tokens"]) ??
    asNumber(source["cache_write_tokens"]) ??
    asNumber(metadataMetrics?.["cache_creation_tokens"]);
  const legacyInput = asNumber(source["input_tokens"]);
  const completion = asNumber(source["completion_tokens"]) ?? asNumber(source["output_tokens"]);
  const cost =
    asNumber(source["cost_usd"]) ??
    asNumber(source["costUsd"]) ??
    asNumber(extra?.["cost_usd"]);
  let inputTokens: number | undefined;
  if (prompt !== undefined) {
    inputTokens = prompt;
  } else if (legacyInput !== undefined) {
    inputTokens = legacyInput + (cached ?? 0) + (cacheWrite ?? 0);
  } else if (cached !== undefined || cacheWrite !== undefined) {
    inputTokens = (cached ?? 0) + (cacheWrite ?? 0);
  }
  if (inputTokens === undefined && completion === undefined && cost === undefined) return undefined;
  return {
    inputTokens,
    outputTokens: completion,
    cacheReadTokens: cached,
    cacheWriteTokens: cacheWrite,
    reasoningTokens: asNumber(source["reasoning_tokens"]) ?? asNumber(extra?.["reasoning_tokens"]),
    costUsd: cost,
    costSource: cost !== undefined ? "reported" : undefined,
  };
}

function looksLikeDevinAtif(value: unknown): boolean {
  const row = asRecord(value);
  if (!row || !asArray(row["steps"])) return false;
  const schema = asString(row["schema_version"]) ?? "";
  const agent = asRecord(row["agent"]);
  const name = (asString(agent?.["name"]) ?? "").toLowerCase();
  if (schema.startsWith("ATIF-v1")) return true;
  if (name.includes("devin")) return true;
  return asString(row["session_id"]) !== undefined && asArray(row["steps"])!.some((step) => asRecord(step)?.["tool_calls"]);
}

function isDevinChatRecord(value: unknown): boolean {
  const row = asRecord(value);
  if (!row) return false;
  if (asRecord(row["chat_message"])) return true;
  const role = asString(row["role"]);
  return role === "user" || role === "assistant" || role === "system" || role === "tool";
}

function isDevinChatMessage(value: unknown): boolean {
  const row = asRecord(value);
  if (!row) return false;
  if (asRecord(row["chat_message"])) return true;
  const chat = row;
  const role = asString(chat["role"]);
  if (role === "tool" && (chat["tool_call_id"] !== undefined || chat["toolCallId"] !== undefined)) return true;
  if (role === "assistant" && asArray(chat["tool_calls"])) {
    const first = asRecord(asArray(chat["tool_calls"])![0]);
    return Boolean(
      first && (first["name"] !== undefined || first["function_name"] !== undefined) && first["function"] === undefined,
    );
  }
  return false;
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

function stablePathHash(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function isCursorStyleToolCall(value: unknown): boolean {
  const row = asRecord(value);
  const calls = asArray(row?.["tool_calls"]);
  const first = asRecord(calls?.[0]);
  return Boolean(first?.["function"]);
}

function messagesFromObject(value: unknown): unknown[] {
  const row = asRecord(value);
  if (!row) return [];
  return asArray(row["messages"]) ?? asArray(row["chat_messages"]) ?? [];
}

function mapSource(source: string | undefined): NormalizedStep["source"] {
  if (source === "user") return "user";
  if (source === "system") return "system";
  return "agent";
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

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  const blocks = asArray(content) ?? [];
  return blocks
    .map((block) => {
      if (typeof block === "string") return block;
      const part = asRecord(block);
      return asString(part?.["text"]) ?? asString(part?.["content"]) ?? "";
    })
    .filter(Boolean)
    .join("\n");
}

function toolErrored(row: Record<string, unknown>, text: string): boolean {
  const status = asString(row["status"]);
  if (asBoolean(row["is_error"]) ?? asBoolean(row["isError"]) ?? asBoolean(row["errored"])) return true;
  if (status === "error" || status === "failed") return true;
  const exitCode = exitCodeFrom(row, text);
  if (exitCode !== undefined) return exitCode !== 0;
  return looksLikeError(text);
}

function exitCodeFrom(row: Record<string, unknown>, text: string): number | undefined {
  const direct = asNumber(row["exit_code"]) ?? asNumber(row["exitCode"]);
  if (direct !== undefined) return direct;
  const match = text.match(/(?:exit(?:ed)?(?: with)? code|exit_code)\s*[:=]?\s*(-?\d+)/i);
  return match?.[1] ? Number(match[1]) : undefined;
}

function looksLikeError(text: string): boolean {
  return /(?:\bENOENT\b|no such file or directory|command not found|\berror:)/i.test(text);
}

function basenameId(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.(jsonl|json|md|txt)$/i, "");
}
