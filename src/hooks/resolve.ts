import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { discoverSessions } from "../adapters/discover";
import { readFirstNonEmptyLine } from "../io/lines";
import type { HarnessName } from "../model/types";
import type { ParsedHookInput } from "./types";

export async function resolveSessionPath(
  input: ParsedHookInput,
  options: { home?: string; cwd?: string; signal?: AbortSignal } = {},
): Promise<string> {
  const home = options.home ?? homedir();
  const cwd = input.cwd ?? options.cwd ?? process.cwd();
  throwIfAborted(options.signal);
  if (input.sessionPath) {
    const resolved = await existingFile(expandPath(input.sessionPath, home, cwd));
    if (resolved) return resolved;
    const retried = await retryMissing(expandPath(input.sessionPath, home, cwd), options.signal);
    if (retried) return retried;
    throw new Error(`session file not found: ${input.sessionPath}`);
  }
  if (input.sessionId) {
    const found = await findSessionById(input.sessionId, input.harness, home, options.signal);
    if (found) return found;
    throw new Error(`no local session matched id ${input.sessionId}`);
  }
  throw new Error("hook input is missing a session path or session id");
}

export function expandPath(path: string, home: string, cwd: string): string {
  let expanded = path;
  if (expanded === "~") expanded = home;
  else if (expanded.startsWith("~/") || expanded.startsWith("~\\")) expanded = join(home, expanded.slice(2));
  return isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
}

async function existingFile(path: string): Promise<string | undefined> {
  const info = await stat(path).catch(() => undefined);
  return info?.isFile() ? path : undefined;
}

async function retryMissing(path: string, signal?: AbortSignal): Promise<string | undefined> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    throwIfAborted(signal);
    await sleep(50);
    const found = await existingFile(path);
    if (found) return found;
  }
  return undefined;
}

async function findSessionById(
  sessionId: string,
  harness: HarnessName | undefined,
  home: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  throwIfAborted(signal);
  const discovered = await discoverSessions({
    home,
    harnesses: harness ? [harness] : undefined,
  });
  const needle = sessionId.toLowerCase();
  for (const item of discovered) {
    throwIfAborted(signal);
    if (item.path.toLowerCase().includes(needle)) return item.path;
  }
  for (const item of discovered) {
    throwIfAborted(signal);
    const id = await readSessionId(item.path);
    if (id && id === sessionId) return item.path;
  }
  return undefined;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error("hook timed out");
    error.name = "AbortError";
    throw error;
  }
}

async function readSessionId(path: string): Promise<string | undefined> {
  try {
    const first = await readFirstNonEmptyLine(path);
    if (!first) return undefined;
    const record = JSON.parse(first) as Record<string, unknown>;
    if (typeof record["sessionId"] === "string") return record["sessionId"];
    if (typeof record["id"] === "string") return record["id"];
    const payload = record["payload"];
    if (payload && typeof payload === "object") {
      const body = payload as Record<string, unknown>;
      if (typeof body["session_id"] === "string") return body["session_id"];
      if (typeof body["id"] === "string") return body["id"];
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}
