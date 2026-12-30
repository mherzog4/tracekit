import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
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

export async function writeStore(
  outDir: string,
  sessions: NormalizedSession[],
  files: Map<string, string>,
): Promise<StoreIndex> {
  await mkdir(join(outDir, "sessions"), { recursive: true, mode: 0o700 });
  await chmod(outDir, 0o700).catch(() => undefined);
  await chmod(join(outDir, "sessions"), 0o700).catch(() => undefined);
  const index: StoreIndex = {
    version: 1,
    updated_at: new Date().toISOString(),
    sessions: [],
  };
  const unique = uniqueSessions(sessions);
  for (const session of unique) {
    const file = `sessions/${safeId(session.sessionId)}.atif.jsonl`;
    const body = files.get(session.sessionId);
    if (!body) continue;
    const dest = join(outDir, file);
    await writeFile(dest, body, { encoding: "utf8", mode: 0o600 });
    await chmod(dest, 0o600).catch(() => undefined);
    index.sessions.push({
      session_id: session.sessionId,
      harness: session.harness,
      source_path: session.sourcePath,
      file,
    });
  }
  const indexPath = join(outDir, "index.json");
  await writeFile(indexPath, JSON.stringify(index, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await chmod(indexPath, 0o600).catch(() => undefined);
  return index;
}

export async function readStore(dir: string): Promise<NormalizedSession[]> {
  const indexPath = join(dir, "index.json");
  try {
    const index = JSON.parse(await readFile(indexPath, "utf8")) as StoreIndex;
    const sessions: NormalizedSession[] = [];
    for (const entry of index.sessions) {
      const filePath = resolveStoreFile(dir, entry.file);
      const text = await readFile(filePath, "utf8");
      sessions.push(...sessionsFromAtifJsonl(text, entry.source_path));
    }
    return sessions;
  } catch (error) {
    if (error instanceof Error && /escapes store directory|ATIF events/.test(error.message)) {
      throw error;
    }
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

export function uniqueSessions(sessions: NormalizedSession[]): NormalizedSession[] {
  const byId = new Map<string, NormalizedSession>();
  for (const session of sessions) {
    byId.set(session.sessionId, session);
  }
  return [...byId.values()];
}

function resolveStoreFile(dir: string, file: string): string {
  if (isAbsolute(file) || file.split(/[\\/]/).includes("..")) {
    throw new Error(`store index path escapes store directory: ${file}`);
  }
  const resolved = resolve(dir, file);
  const root = resolve(dir);
  const rel = relative(root, resolved);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`store index path escapes store directory: ${file}`);
  }
  return resolved;
}

function safeId(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]+/g, "_");
}
