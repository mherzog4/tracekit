import { readFile } from "node:fs/promises";
import { Chunk, Effect, Stream } from "effect";
import type { NormalizedSession } from "../model/types";
import { parseClaudeCodeSession } from "./claude-code";
import { joinCodexSessions, parseCodexSession } from "./codex-cli";
import { parseCursorSession } from "./cursor";
import { parseDevinSession } from "./devin";
import { discoverSessions, readSessionText, type DiscoverOptions, type DiscoveredSession } from "./discover";
import { loadOpencodeSession } from "./opencode";
import { linkPiParentSessions, parsePiSession } from "./pi";

export interface LoadFailure {
  path: string;
  harness: NormalizedSession["harness"];
  code: "unreadable" | "corrupt" | "parse_failed";
  message: string;
}

export interface LoadResult {
  sessions: NormalizedSession[];
  failures: LoadFailure[];
}

export async function loadDiscoveredSessions(
  options: DiscoverOptions & { concurrency?: number } = {},
): Promise<NormalizedSession[]> {
  const result = await loadDiscoveredSessionsDetailed(options);
  if (result.failures.length > 0 && result.sessions.length === 0) {
    throw new Error(result.failures[0]?.message ?? "failed to load sessions");
  }
  return result.sessions;
}

export async function loadDiscoveredSessionsDetailed(
  options: DiscoverOptions & { concurrency?: number } = {},
): Promise<LoadResult> {
  const discovered = await discoverSessions(options);
  return loadDiscoveredStream(discovered, options.concurrency ?? 4);
}

export async function loadDiscoveredStream(
  discovered: DiscoveredSession[],
  concurrency = 4,
): Promise<LoadResult> {
  const sessions: NormalizedSession[] = [];
  const failures: LoadFailure[] = [];
  const stream = Stream.fromIterable(discovered).pipe(
    Stream.mapEffect(
      (item) =>
        Effect.promise(async () => {
          try {
            const session = await loadOne(item.harness, item.path, item.relatedPaths);
            if (isCorruptEmptySession(session)) {
              throw new Error(`corrupt session file: ${item.path}`);
            }
            return { ok: true as const, session };
          } catch (error) {
            return { ok: false as const, failure: classifyLoadFailure(item, error) };
          }
        }),
      { concurrency: Math.max(1, concurrency) },
    ),
  );
  const loaded = Chunk.toReadonlyArray(await Effect.runPromise(Stream.runCollect(stream)));
  for (const item of loaded) {
    if (item.ok) sessions.push(item.session);
    else failures.push(item.failure);
  }
  return {
    sessions: linkPiParentSessions(joinCodexSessions(sessions)),
    failures,
  };
}

function isCorruptEmptySession(session: NormalizedSession): boolean {
  const steps = session.trajectories.reduce((sum, trajectory) => sum + trajectory.steps.length, 0);
  return steps === 0 && (session.diagnostics?.skippedMalformed ?? 0) > 0;
}

function classifyLoadFailure(item: DiscoveredSession, error: unknown): LoadFailure {
  const message = error instanceof Error ? error.message : String(error);
  const code = /ENOENT|EACCES|unreadable/i.test(message)
    ? "unreadable"
    : /JSON|corrupt|parse/i.test(message)
      ? "corrupt"
      : "parse_failed";
  return { path: item.path, harness: item.harness, code, message };
}

export async function loadOne(
  harness: NormalizedSession["harness"],
  path: string,
  relatedPaths: string[] = [],
): Promise<NormalizedSession> {
  if (harness === "opencode") {
    return loadOpencodeSession(path);
  }
  const text = await readSessionText(path);
  if (harness === "claude-code") {
    const subagents = [];
    const jsonl = relatedPaths.filter((item) => item.endsWith(".jsonl"));
    for (const subPath of jsonl) {
      const metaPath = subPath.replace(/\.jsonl$/i, ".meta.json");
      let metaText: string | undefined;
      try {
        metaText = await readFile(metaPath, "utf8");
      } catch {
        metaText = undefined;
      }
      subagents.push({
        path: subPath,
        text: await readSessionText(subPath),
        metaText,
      });
    }
    return parseClaudeCodeSession({ sessionPath: path, sessionText: text, subagents });
  }
  if (harness === "codex-cli") {
    return parseCodexSession({ path, text });
  }
  if (harness === "cursor") {
    const subagents = [];
    for (const subPath of relatedPaths.filter((item) => /\.(jsonl|txt)$/i.test(item))) {
      subagents.push({ path: subPath, text: await readSessionText(subPath) });
    }
    return parseCursorSession({ path, text, subagents });
  }
  if (harness === "devin") {
    return parseDevinSession({ path, text });
  }
  if (harness === "pi") {
    return parsePiSession({ path, text });
  }
  throw new Error(`unsupported harness ${harness} for ${path}`);
}
