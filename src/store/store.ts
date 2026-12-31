import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { sessionsFromAtifJsonl } from "../atif/from-atif";
import { missingStoreError, storeCorruptError } from "../cli/errors";
import { writeFileAtomic } from "../io/atomic";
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

export interface WriteStoreOptions {
  merge?: boolean;
  locked?: boolean;
}

export async function writeStore(
  outDir: string,
  sessions: NormalizedSession[],
  files: Map<string, string>,
  options: WriteStoreOptions = {},
): Promise<StoreIndex> {
  return withStoreLock(outDir, async () => {
    await mkdir(join(outDir, "sessions"), { recursive: true, mode: 0o700 });
    await chmod(outDir, 0o700).catch(() => undefined);
    await chmod(join(outDir, "sessions"), 0o700).catch(() => undefined);
    const merge = options.merge ?? true;
    const existing = merge ? await readIndexIfPresent(outDir) : emptyIndex();
    const byId = new Map(existing.sessions.map((entry) => [entry.session_id, entry]));
    const unique = uniqueSessions(sessions);
    for (const session of unique) {
      const body = files.get(session.sessionId);
      if (!body) continue;
      const file = storeRelativePath(session.sessionId);
      await writeFileAtomic(join(outDir, file), body, 0o600);
      byId.set(session.sessionId, {
        session_id: session.sessionId,
        harness: session.harness,
        source_path: session.sourcePath,
        file,
      });
    }
    const index: StoreIndex = {
      version: 1,
      updated_at: new Date().toISOString(),
      sessions: [...byId.values()].sort((a, b) => a.session_id.localeCompare(b.session_id)),
    };
    await writeFileAtomic(join(outDir, "index.json"), `${JSON.stringify(index, null, 2)}\n`, 0o600);
    return index;
  });
}

export async function persistSession(
  outDir: string,
  session: NormalizedSession,
  body: string,
): Promise<StoreIndex["sessions"][number]> {
  await mkdir(join(outDir, "sessions"), { recursive: true, mode: 0o700 });
  const file = storeVersionedPath(session.sessionId, body);
  await writeFileAtomic(join(outDir, file), body, 0o600);
  return {
    session_id: session.sessionId,
    harness: session.harness,
    source_path: session.sourcePath,
    file,
  };
}

export async function readIndexedSession(
  dir: string,
  sessionId: string,
): Promise<NormalizedSession | undefined> {
  const index = await readIndexIfPresent(dir);
  const entry = index.sessions.find((item) => item.session_id === sessionId);
  if (!entry) return undefined;
  const text = await readFile(resolveStoreFile(dir, entry.file), "utf8");
  return sessionsFromAtifJsonl(text, entry.source_path)[0];
}

export async function commitIndex(
  outDir: string,
  entries: StoreIndex["sessions"],
  options: WriteStoreOptions = {},
): Promise<StoreIndex> {
  const write = async () => {
    const merge = options.merge ?? true;
    const existing = merge ? await readIndexIfPresent(outDir) : emptyIndex();
    const byId = new Map(existing.sessions.map((entry) => [entry.session_id, entry]));
    for (const entry of entries) byId.set(entry.session_id, entry);
    const index: StoreIndex = {
      version: 1,
      updated_at: new Date().toISOString(),
      sessions: [...byId.values()].sort((a, b) => a.session_id.localeCompare(b.session_id)),
    };
    await writeFileAtomic(join(outDir, "index.json"), `${JSON.stringify(index, null, 2)}\n`, 0o600);
    return index;
  };
  return options.locked ? write() : withStoreLock(outDir, write);
}

export async function readStore(dir: string): Promise<NormalizedSession[]> {
  const info = await stat(dir).catch(() => undefined);
  if (!info) throw missingStoreError(dir);
  const indexPath = join(dir, "index.json");
  const indexInfo = await stat(indexPath).catch(() => undefined);
  if (!indexInfo) throw missingStoreError(dir);

  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(indexPath, "utf8"));
  } catch (error) {
    throw storeCorruptError(dir, error instanceof Error ? error.message : "index.json is not valid JSON");
  }
  const index = asIndex(parsed);
  if (!index) throw storeCorruptError(dir, "index.json is missing a sessions array");

  const sessions: NormalizedSession[] = [];
  for (const entry of index.sessions) {
    const filePath = resolveStoreFile(dir, entry.file);
    let text: string;
    try {
      text = await readFile(filePath, "utf8");
    } catch (error) {
      throw storeCorruptError(
        dir,
        `indexed session ${entry.session_id} is unreadable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      sessions.push(...sessionsFromAtifJsonl(text, entry.source_path));
    } catch (error) {
      throw storeCorruptError(
        dir,
        `indexed session ${entry.session_id} failed ATIF parse: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return sessions;
}

export function uniqueSessions(sessions: NormalizedSession[]): NormalizedSession[] {
  const byId = new Map<string, NormalizedSession>();
  for (const session of sessions) {
    byId.set(session.sessionId, session);
  }
  return [...byId.values()];
}

export function storeRelativePath(sessionId: string): string {
  return `sessions/${storeFileName(sessionId)}`;
}

export function storeFileName(sessionId: string): string {
  const safe = sessionId.replace(/[^A-Za-z0-9._-]+/g, "_");
  if (safe === sessionId && safe.length > 0 && safe !== "." && safe !== "..") {
    return `${safe}.atif.jsonl`;
  }
  const hash = createHash("sha256").update(sessionId).digest("hex").slice(0, 16);
  const prefix = safe.replace(/^\.+/, "") || "session";
  return `${prefix}-${hash}.atif.jsonl`;
}

export function storeVersionedPath(sessionId: string, body: string): string {
  const base = storeFileName(sessionId).replace(/\.atif\.jsonl$/, "");
  const digest = createHash("sha256").update(body).digest("hex").slice(0, 12);
  const nonce = randomBytes(4).toString("hex");
  return `sessions/${base}.${digest}.${nonce}.atif.jsonl`;
}

async function readIndexIfPresent(dir: string): Promise<StoreIndex> {
  const indexPath = join(dir, "index.json");
  const info = await stat(indexPath).catch(() => undefined);
  if (!info) return emptyIndex();
  try {
    const parsed = JSON.parse(await readFile(indexPath, "utf8")) as unknown;
    const index = asIndex(parsed);
    if (!index) throw storeCorruptError(dir, "index.json is missing a sessions array");
    return index;
  } catch (error) {
    if (error instanceof Error && error.name === "TracekitError") throw error;
    throw storeCorruptError(dir, error instanceof Error ? error.message : "index.json is not valid JSON");
  }
}

function emptyIndex(): StoreIndex {
  return { version: 1, updated_at: new Date().toISOString(), sessions: [] };
}

function asIndex(value: unknown): StoreIndex | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record["sessions"])) return undefined;
  const sessions: StoreIndex["sessions"] = [];
  for (const item of record["sessions"]) {
    if (item === null || typeof item !== "object") return undefined;
    const entry = item as Record<string, unknown>;
    if (
      typeof entry["session_id"] !== "string" ||
      typeof entry["harness"] !== "string" ||
      typeof entry["source_path"] !== "string" ||
      typeof entry["file"] !== "string"
    ) {
      return undefined;
    }
    sessions.push({
      session_id: entry["session_id"],
      harness: entry["harness"],
      source_path: entry["source_path"],
      file: entry["file"],
    });
  }
  return {
    version: 1,
    updated_at: typeof record["updated_at"] === "string" ? record["updated_at"] : new Date().toISOString(),
    sessions,
  };
}

export function resolveStoreFile(dir: string, file: string): string {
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

export async function withStoreLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const lockPath = join(dir, "index.lock");
  const started = Date.now();
  while (true) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      try {
        await handle.writeFile(`${process.pid}\n`);
        return await fn();
      } finally {
        await handle.close().catch(() => undefined);
        await unlink(lockPath).catch(() => undefined);
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      if (await reclaimStaleLock(lockPath)) continue;
      if (Date.now() - started > 30_000) {
        throw new Error(`timed out waiting for store lock at ${lockPath}`);
      }
      await sleep(25);
    }
  }
}

async function reclaimStaleLock(lockPath: string): Promise<boolean> {
  try {
    const info = await stat(lockPath);
    const text = (await readFile(lockPath, "utf8")).trim();
    const pid = Number(text);
    const ageMs = Date.now() - info.mtimeMs;
    if ((!Number.isInteger(pid) || pid <= 0) && ageMs > 2_000) {
      await unlink(lockPath);
      return true;
    }
    if (Number.isInteger(pid) && pid > 0 && !pidAlive(pid)) {
      await unlink(lockPath);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}
