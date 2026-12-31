import { readFile } from "node:fs/promises";
import { inferRegisteredHarness } from "../adapters/registry";
import type { HarnessName } from "../model/types";
import type { ParsedHookInput } from "./types";

export async function parseHookInput(options: {
  path?: string;
  harness?: HarnessName;
  sessionId?: string;
  stdinText?: string;
  env?: NodeJS.ProcessEnv;
}): Promise<ParsedHookInput> {
  const env = options.env ?? process.env;
  const fromEnv = await readEnvPayload(env);
  const fromStdin = parseJsonObject(options.stdinText);
  const raw = { ...fromEnv, ...fromStdin };

  const pane = unwrapPane(raw);
  const agentSession = asRecord(pane["agent_session"] ?? raw["agent_session"]);
  const sessionPath =
    firstString(options.path) ??
    firstString(raw["transcript_path"]) ??
    firstString(raw["session_path"]) ??
    firstString(raw["session_file"]) ??
    firstString(raw["sessionPath"]) ??
    firstString(raw["agent_session_path"]) ??
    firstString(raw["agentSessionPath"]) ??
    (agentSession["kind"] === "path" ? firstString(agentSession["value"]) : undefined) ??
    firstString(env["TRACEKIT_SESSION_PATH"]) ??
    firstString(env["PI_SESSION_FILE"]) ??
    firstString(env["PI_SESSION_PATH"]);

  const sessionId =
    firstString(options.sessionId) ??
    firstString(raw["session_id"]) ??
    firstString(raw["sessionId"]) ??
    firstString(raw["agent_session_id"]) ??
    (agentSession["kind"] === "id" ? firstString(agentSession["value"]) : undefined) ??
    firstString(env["PI_SESSION_ID"]) ??
    firstString(env["SESSION_ID"]);

  const harness =
    options.harness ??
    inferHarness(raw, env) ??
    undefined;

  const eventName =
    firstString(raw["hook_event_name"]) ??
    firstString(raw["event"]) ??
    firstString(raw["type"]) ??
    firstString(env["HERDR_PLUGIN_EVENT"]) ??
    firstString(env["HOOK_EVENT"]) ??
    firstString(env["HRDR_HOOK_EVENT"]);

  return {
    harness,
    sessionId,
    sessionPath,
    cwd: firstString(raw["cwd"]) ?? firstString(env["PWD"]),
    stopHookActive: raw["stop_hook_active"] === true || raw["stopHookActive"] === true,
    eventName,
    agentStatus: firstString(raw["agent_status"]) ?? firstString(raw["agentStatus"]),
    source: options.path
      ? "flag"
      : Object.keys(fromStdin).length > 0
        ? "stdin"
        : Object.keys(fromEnv).length > 0
          ? env["HERDR_PLUGIN_EVENT_JSON"]
            ? "herdr"
            : "env"
          : "unknown",
    raw,
  };
}

export function parseJsonObject(text: string | undefined): Record<string, unknown> {
  if (!text || text.trim() === "") return {};
  const parsed = JSON.parse(text) as unknown;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("hook input must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

async function readEnvPayload(env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  const blobs = [
    env["HERDR_PLUGIN_EVENT_JSON"],
    env["HERDR_PLUGIN_CONTEXT_JSON"],
    env["TRACEKIT_HOOK_PAYLOAD"],
  ];
  let merged: Record<string, unknown> = {};
  for (const blob of blobs) {
    if (!blob || blob.trim() === "") continue;
    merged = { ...merged, ...parseJsonObject(blob) };
  }
  const payloadPath = env["HOOK_PAYLOAD"];
  if (payloadPath && payloadPath.trim() !== "") {
    const text = await readFile(payloadPath, "utf8");
    merged = { ...merged, ...parseJsonObject(text) };
  }
  return merged;
}

function inferHarness(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): HarnessName | undefined {
  const explicit =
    aliasHarness(firstString(raw["harness"])) ??
    aliasHarness(firstString(raw["agent"])) ??
    aliasHarness(firstString(asRecord(raw["agent_session"])["agent"])) ??
    aliasHarness(firstString(asRecord(unwrapPane(raw)["agent_session"])["agent"])) ??
    aliasHarness(firstString(env["TRACEKIT_HARNESS"]));
  if (explicit) return explicit;
  if (firstString(raw["turn_id"]) || firstString(raw["turnId"])) return "codex-cli";
  const event = (firstString(raw["hook_event_name"]) ?? firstString(raw["event"]) ?? "").toLowerCase();
  if (event === "agent_settled" || event === "agent_end" || event === "agent_before_settle") return "pi";
  const path =
    firstString(raw["transcript_path"]) ??
    firstString(raw["session_path"]) ??
    firstString(raw["session_file"]) ??
    firstString(raw["agent_session_path"]);
  if (path) {
    const normalized = path.replace(/\\/g, "/");
    if (normalized.includes("/.claude/") || /\/claude-code\//.test(normalized)) return "claude-code";
    if (normalized.includes("/.codex/") || /rollout-.*\.jsonl/.test(normalized)) return "codex-cli";
    if (normalized.includes("/.pi/") || normalized.includes("/sessions/--")) return "pi";
    if (
      normalized.includes("/opencode/") ||
      normalized.includes("/.local/share/opencode/") ||
      /(?:^|[\\/])opencode(?:-[A-Za-z0-9._-]+)?\.db(?:#|$)/.test(normalized)
    ) {
      return "opencode";
    }
    if (
      normalized.includes("/.cursor/") ||
      normalized.includes("/cursor/") ||
      normalized.includes("/agent-transcripts/")
    ) {
      return "cursor";
    }
    if (normalized.includes("/devin/") || /\/transcripts\/[^/]+\.json$/.test(normalized)) return "devin";
  }
  if (event === "stop" && !firstString(raw["turn_id"])) return "claude-code";
  return undefined;
}

function aliasHarness(value: string | undefined): HarnessName | undefined {
  if (!value) return undefined;
  const inferred = inferRegisteredHarness(value.trim().toLowerCase());
  return inferred === "unknown" ? undefined : inferred;
}

function firstString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function unwrapPane(raw: Record<string, unknown>): Record<string, unknown> {
  const result = asRecord(raw["result"]);
  if (Object.keys(result).length > 0) return result;
  const pane = asRecord(raw["pane"]);
  if (Object.keys(pane).length > 0) return pane;
  return raw;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}
