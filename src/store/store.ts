import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sessionsFromAtifJsonl } from "../atif/from-atif";
import type { NormalizedSession } from "../model/types";

export interface StoreIndex {
  version: 1;
  updated_at: string;
  sessions: Array<{
    session_id: string;
    harness: string;
    source_path: string;
    file: string;
  }>;
}

export async function writeStore(outDir: string, sessions: NormalizedSession[], files: Map<string, string>): Promise<StoreIndex> {
  await mkdir(join(outDir, "sessions"), { recursive: true });
  const index: StoreIndex = {
    version: 1,
    updated_at: new Date().toISOString(),
    sessions: [],
  };
  for (const session of sessions) {
    const file = `sessions/${safeId(session.sessionId)}.atif.jsonl`;
    const body = files.get(session.sessionId);
    if (!body) continue;
    await writeFile(join(outDir, file), body, "utf8");
    index.sessions.push({
      session_id: session.sessionId,
      harness: session.harness,
      source_path: session.sourcePath,
      file,
    });
  }
  await writeFile(join(outDir, "index.json"), JSON.stringify(index, null, 2) + "\n", "utf8");
  return index;
}

export async function readStore(dir: string): Promise<NormalizedSession[]> {
  const indexPath = join(dir, "index.json");
  try {
    const index = JSON.parse(await readFile(indexPath, "utf8")) as StoreIndex;
    const sessions: NormalizedSession[] = [];
    for (const entry of index.sessions) {
      const text = await readFile(join(dir, entry.file), "utf8");
      sessions.push(...sessionsFromAtifJsonl(text, entry.source_path));
    }
    return sessions;
  } catch {
    const sessionsDir = join(dir, "sessions");
    const names = await readdir(sessionsDir).catch(() => []);
    const sessions: NormalizedSession[] = [];
    for (const name of names) {
      if (!name.endsWith(".atif.jsonl")) continue;
      const text = await readFile(join(sessionsDir, name), "utf8");
      sessions.push(...sessionsFromAtifJsonl(text, join(sessionsDir, name)));
    }
    return sessions;
  }
}

function safeId(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]+/g, "_");
}
