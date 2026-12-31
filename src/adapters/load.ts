import { readFile } from "node:fs/promises";
import type { NormalizedSession } from "../model/types";
import { parseClaudeCodeSession } from "./claude-code";
import { joinCodexSessions, parseCodexSession } from "./codex-cli";
import { discoverSessions, readSessionText, type DiscoverOptions } from "./discover";
import { linkPiParentSessions, parsePiSession } from "./pi";

export async function loadDiscoveredSessions(
  options: DiscoverOptions = {},
): Promise<NormalizedSession[]> {
  const discovered = await discoverSessions(options);
  const sessions: NormalizedSession[] = [];
  for (const item of discovered) {
    sessions.push(await loadOne(item.harness, item.path, item.relatedPaths));
  }
  return linkPiParentSessions(joinCodexSessions(sessions));
}

export async function loadOne(
  harness: NormalizedSession["harness"],
  path: string,
  relatedPaths: string[] = [],
): Promise<NormalizedSession> {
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
  return parsePiSession({ path, text });
}
