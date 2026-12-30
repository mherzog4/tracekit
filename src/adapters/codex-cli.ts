import type {
  Metrics,
  NormalizedSession,
  NormalizedStep,
  NormalizedTrajectory,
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
  const sessionId = asString(meta["id"]) ?? asString(meta["session_id"]) ?? basenameId(input.path);
  const cwd = asString(meta["cwd"]);
  const source = meta["source"];
  const isSubagent = isSubagentSource(source);
  const parentThreadId = parentFromSource(source) ?? asString(meta["parent_thread_id"]);

  const steps: NormalizedStep[] = [];
  let current: NormalizedStep | undefined;
  let stepId = 0;
  const actions = new Map<string, ReturnType<typeof fillAction>>();
  let model: string | undefined;
  const hasResponseMessages = records.some((record) => {
    if (asString(record["type"]) !== "response_item") return false;
    const payload = asRecord(record["payload"]);
    return asString(payload?.["type"]) === "message";
  });

  const open = (sourceKind: NormalizedStep["source"], timestamp?: string): NormalizedStep => {
    stepId += 1;
    current = {
      stepId,
      source: sourceKind,
      text: "",
      actions: [],
      startTime: timestamp,
      endTime: timestamp,
    };
    steps.push(current);
    return current;
  };

  for (const record of records) {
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
      if (eventType === "user_message") {
        if (hasResponseMessages) continue;
        const text = asString(payload["message"]) ?? "";
        current = undefined;
        const step = open("user", timestamp);
        step.text = text;
        current = undefined;
        continue;
      }
      if (eventType === "agent_message") {
        if (hasResponseMessages) continue;
        const text = asString(payload["message"]) ?? "";
        if (!current || current.source !== "agent") current = open("agent", timestamp);
        current.text = current.text ? `${current.text}\n${text}` : text;
        current.endTime = timestamp ?? current.endTime;
        continue;
      }
      if (eventType === "token_count") {
        const metrics = metricsFromCodex(asRecord(asRecord(payload["info"])?.["last_token_usage"]));
        if (metrics) attachMetrics(metrics);
        continue;
      }
      continue;
    }

    if (type === "token_usage_record") {
      const metrics = metricsFromCodex(asRecord(payload["usage"]));
      if (metrics) attachMetrics(metrics);
      continue;
    }

    if (type !== "response_item") continue;
    const itemType = asString(payload["type"]);

    if (itemType === "message") {
      const role = asString(payload["role"]);
      const text = contentItemsToText(payload["content"]);
      if (role === "user") {
        current = undefined;
        const step = open("user", timestamp);
        step.text = text;
        current = undefined;
      } else if (role === "assistant") {
        if (!current || current.source !== "agent") current = open("agent", timestamp);
        current.text = current.text ? `${current.text}\n${text}` : text;
        current.endTime = timestamp ?? current.endTime;
        current.stopReason = "completed";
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
      continue;
    }

    if (itemType === "function_call_output" || itemType === "custom_tool_call_output") {
      const actionId = asString(payload["call_id"]) ?? "";
      const output = stringifyOutput(payload["output"]);
      const existing = actions.get(actionId);
      if (existing) {
        existing.outputText = output;
        existing.errored = /exit(?:ed)? with code (?!0)\d+|error|failed/i.test(output) && !/code 0/.test(output);
        const exit = output.match(/exit(?:ed)? with code (\d+)/i);
        if (exit) existing.exitCode = Number(exit[1]);
      }
      if (current) current.endTime = timestamp ?? current.endTime;
      current = undefined;
    }
  }

  function attachMetrics(metrics: Metrics): void {
    if (current?.source === "agent") {
      current.metrics = metrics;
      return;
    }
    const lastAgent = [...steps].reverse().find((step) => step.source === "agent");
    if (lastAgent) {
      lastAgent.metrics = metrics;
      return;
    }
    const step = open("agent");
    step.metrics = metrics;
  }

  const trajectory: NormalizedTrajectory = {
    trajectoryId: sessionId,
    sessionId: asString(meta["session_id"]) ?? sessionId,
    harness: "codex-cli",
    cwd,
    model,
    agentName: "codex-cli",
    steps,
    status: "completed",
    sourcePath: input.path,
    startTime: steps[0]?.startTime,
    endTime: steps[steps.length - 1]?.endTime,
    parentTrajectoryId: isSubagent ? parentThreadId : undefined,
    parentReason: isSubagent ? "subagent" : undefined,
  };

  return {
    sessionId: trajectory.sessionId,
    harness: "codex-cli",
    cwd,
    sourcePath: input.path,
    trajectories: [trajectory],
  };
}

function isSubagentSource(source: unknown): boolean {
  if (source === "subagent") return true;
  const obj = asRecord(source);
  return Boolean(obj && "subagent" in obj);
}

function parentFromSource(source: unknown): string | undefined {
  const obj = asRecord(source);
  const sub = obj?.["subagent"];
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
    reasoningTokens: asNumber(usage["reasoning_output_tokens"]),
  };
}

function basenameId(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.jsonl(?:\.zst)?$/i, "");
}
