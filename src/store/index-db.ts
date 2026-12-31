import { chmod, mkdir, readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { sessionsFromAtifJsonl } from "../atif/from-atif";
import { missingStoreError, storeCorruptError } from "../cli/errors";
import { DETECTOR_SET_VERSION, runDetectors } from "../detectors/index";
import type { Finding, NormalizedSession } from "../model/types";
import { sourceStillPresent } from "../adapters/opencode";
import { fingerprintFile, type SourceFingerprint } from "./fingerprint";
import { searchDocsForSession, ftsQuery, type SearchDocKind } from "./search-docs";
import { openSqlite, type SqliteDatabase } from "./sqlite";
import { readStore, withStoreLock, type StoreIndex } from "./store";

export const INDEX_SCHEMA_VERSION = 2;
export const INDEX_DB_NAME = "index.sqlite";

export interface IndexedSource {
  path: string;
  sessionId: string;
  harness: string;
  size: number;
  mtimeMs: number;
  hash: string;
  relatedJson: string;
}

export interface CachedSession {
  session: NormalizedSession;
  findings: Finding[];
  storeFile: string;
  detectorVersion: string;
}

export interface SearchHit {
  session_id: string;
  trajectory_id: string;
  kind: SearchDocKind;
  step_id: number | null;
  harness: string;
  snippet: string;
}

export interface DeletedSession {
  session_id: string;
  harness: string;
  source_path: string;
}

export function indexDbPath(dir: string): string {
  return join(dir, INDEX_DB_NAME);
}

export async function ensureIndex(dir: string): Promise<void> {
  const info = await stat(dir).catch(() => undefined);
  if (!info) throw missingStoreError(dir);
  await chmod(dir, 0o700).catch(() => undefined);
  const dbPath = indexDbPath(dir);
  const dbInfo = await stat(dbPath).catch(() => undefined);
  if (!dbInfo) {
    await rebuildIndex(dir);
    return;
  }
  const version = await readSchemaVersion(dbPath);
  if (version !== INDEX_SCHEMA_VERSION) {
    await rebuildIndex(dir);
    return;
  }
  await refreshDetectorFindings(dir);
  await privatizeIndexFiles(dir);
}

export async function rebuildIndex(dir: string, options: { locked?: boolean } = {}): Promise<void> {
  const rebuild = async () => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700).catch(() => undefined);
    const sessions = await readStore(dir);
    const index = await readStoreIndex(dir);
    const byId = new Map(index.sessions.map((entry) => [entry.session_id, entry]));
    const dbPath = indexDbPath(dir);
    const tmpPath = `${dbPath}.rebuild`;
    await unlinkIfExists(tmpPath);
    await unlinkIfExists(`${tmpPath}-wal`);
    await unlinkIfExists(`${tmpPath}-shm`);
    const db = await openSqlite(tmpPath);
    try {
      initSchema(db);
      db.transaction(() => {
        for (const session of sessions) {
          const entry = byId.get(session.sessionId);
          const findings = runDetectors(session);
          upsertSessionRow(db, session, findings, entry?.file ?? "");
          replaceSearchDocs(db, session, findings);
        }
        setMeta(db, "schema_version", String(INDEX_SCHEMA_VERSION));
        setMeta(db, "detector_version", DETECTOR_SET_VERSION);
      });
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      db.exec("PRAGMA journal_mode = DELETE");
    } finally {
      db.close();
    }
    await unlinkIfExists(dbPath);
    await unlinkIfExists(`${dbPath}-wal`);
    await unlinkIfExists(`${dbPath}-shm`);
    const { rename } = await import("node:fs/promises");
    await rename(tmpPath, dbPath);
    await unlinkIfExists(`${tmpPath}-wal`);
    await unlinkIfExists(`${tmpPath}-shm`);
    await privatizeIndexFiles(dir);
  };
  if (options.locked) await rebuild();
  else await withStoreLock(dir, rebuild);
}

export async function refreshDetectorFindings(dir: string): Promise<number> {
  const db = await openWriter(dir);
  try {
    const stored = getMeta(db, "detector_version");
    if (stored === DETECTOR_SET_VERSION) return 0;
    const rows = db.prepare("SELECT session_id, session_json, store_file FROM sessions").all();
    db.transaction(() => {
      for (const row of rows) {
        const session = JSON.parse(String(row["session_json"])) as NormalizedSession;
        const findings = runDetectors(session);
        upsertSessionRow(db, session, findings, String(row["store_file"] ?? ""));
        replaceSearchDocs(db, session, findings);
      }
      setMeta(db, "detector_version", DETECTOR_SET_VERSION);
    });
    return rows.length;
  } finally {
    db.close();
    await privatizeIndexFiles(dir);
  }
}

export async function readCachedSessions(dir: string): Promise<CachedSession[]> {
  await ensureIndex(dir);
  const db = await openSqlite(indexDbPath(dir), { readonly: true });
  try {
    const rows = db
      .prepare(
        "SELECT session_id, session_json, findings_json, store_file, detector_version FROM sessions ORDER BY session_id",
      )
      .all();
    return rows.map((row) => ({
      session: JSON.parse(String(row["session_json"])) as NormalizedSession,
      findings: JSON.parse(String(row["findings_json"])) as Finding[],
      storeFile: String(row["store_file"] ?? ""),
      detectorVersion: String(row["detector_version"] ?? ""),
    }));
  } finally {
    db.close();
  }
}

export async function readCachedSession(dir: string, sessionId: string): Promise<CachedSession | undefined> {
  await ensureIndex(dir);
  const db = await openSqlite(indexDbPath(dir), { readonly: true });
  try {
    const row = db
      .prepare(
        "SELECT session_json, findings_json, store_file, detector_version FROM sessions WHERE session_id = ?",
      )
      .get(sessionId);
    if (!row) return undefined;
    return {
      session: JSON.parse(String(row["session_json"])) as NormalizedSession,
      findings: JSON.parse(String(row["findings_json"])) as Finding[],
      storeFile: String(row["store_file"] ?? ""),
      detectorVersion: String(row["detector_version"] ?? ""),
    };
  } finally {
    db.close();
  }
}

export async function listIndexedSources(dir: string): Promise<IndexedSource[]> {
  const dbPath = indexDbPath(dir);
  const info = await stat(dbPath).catch(() => undefined);
  if (!info) return [];
  const db = await openSqlite(dbPath, { readonly: true });
  try {
    if (schemaVersion(db) !== INDEX_SCHEMA_VERSION) return [];
    return db
      .prepare("SELECT path, session_id, harness, size, mtime_ms, content_hash, related_json FROM sources")
      .all()
      .map((row) => ({
        path: String(row["path"]),
        sessionId: String(row["session_id"]),
        harness: String(row["harness"]),
        size: Number(row["size"]),
        mtimeMs: Number(row["mtime_ms"]),
        hash: String(row["content_hash"]),
        relatedJson: String(row["related_json"] ?? "[]"),
      }));
  } finally {
    db.close();
  }
}

export async function upsertIndexedSession(
  dir: string,
  session: NormalizedSession,
  findings: Finding[],
  storeFile: string,
  sources: SourceFingerprint[],
): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const dbPath = indexDbPath(dir);
  const exists = await stat(dbPath).catch(() => undefined);
  const db = await openSqlite(dbPath);
  try {
    if (!exists || schemaVersion(db) !== INDEX_SCHEMA_VERSION) initSchema(db);
    db.transaction(() => {
      upsertSessionRow(db, session, findings, storeFile);
      replaceSearchDocs(db, session, findings);
      db.prepare("DELETE FROM sources WHERE session_id = ?").run(session.sessionId);
      for (const source of sources) {
        db.prepare(
          `INSERT INTO sources(path, session_id, harness, size, mtime_ms, content_hash, related_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(path) DO UPDATE SET
             session_id = excluded.session_id,
             harness = excluded.harness,
             size = excluded.size,
             mtime_ms = excluded.mtime_ms,
             content_hash = excluded.content_hash,
             related_json = excluded.related_json`,
        ).run(
          source.path,
          session.sessionId,
          session.harness,
          source.size,
          source.mtimeMs,
          source.hash,
          JSON.stringify({
            relatedPaths: source.relatedPaths,
            files: source.files.map((file) => ({ path: file.path, size: file.size, mtimeMs: file.mtimeMs })),
          }),
        );
      }
      setMeta(db, "schema_version", String(INDEX_SCHEMA_VERSION));
      setMeta(db, "detector_version", DETECTOR_SET_VERSION);
    });
  } finally {
    db.close();
    await privatizeIndexFiles(dir);
  }
}

export async function replaceIndexSessions(
  dir: string,
  keepIds: Set<string>,
): Promise<void> {
  const dbPath = indexDbPath(dir);
  const info = await stat(dbPath).catch(() => undefined);
  if (!info) return;
  const db = await openSqlite(dbPath);
  try {
    if (schemaVersion(db) !== INDEX_SCHEMA_VERSION) return;
    const rows = db.prepare("SELECT session_id FROM sessions").all();
    db.transaction(() => {
      for (const row of rows) {
        const sessionId = String(row["session_id"]);
        if (!keepIds.has(sessionId)) deleteSessionRows(db, sessionId);
      }
    });
  } finally {
    db.close();
    await privatizeIndexFiles(dir);
  }
}

export async function deleteIndexedSessions(dir: string, sessionIds: string[]): Promise<void> {
  if (sessionIds.length === 0) return;
  const db = await openWriter(dir);
  try {
    db.transaction(() => {
      for (const sessionId of sessionIds) deleteSessionRows(db, sessionId);
    });
  } finally {
    db.close();
    await privatizeIndexFiles(dir);
  }
}

export async function findDeletedSessions(
  dir: string,
  liveSessionIds: Set<string>,
): Promise<DeletedSession[]> {
  await ensureIndex(dir);
  const cached = await readCachedSessions(dir);
  const sources = await listIndexedSources(dir);
  const sourcesBySession = new Map<string, IndexedSource[]>();
  for (const source of sources) {
    const list = sourcesBySession.get(source.sessionId) ?? [];
    list.push(source);
    sourcesBySession.set(source.sessionId, list);
  }
  const deleted: DeletedSession[] = [];
  for (const item of cached) {
    if (liveSessionIds.has(item.session.sessionId)) continue;
    const sessionSources = sourcesBySession.get(item.session.sessionId) ?? [];
    const paths = sessionSources.length > 0 ? sessionSources.map((source) => source.path) : [item.session.sourcePath];
    const stillPresent = [];
    for (const path of paths) {
      if (await sourceStillPresent(path)) stillPresent.push(path);
    }
    if (stillPresent.length === 0) {
      deleted.push({
        session_id: item.session.sessionId,
        harness: item.session.harness,
        source_path: item.session.sourcePath,
      });
    }
  }
  return deleted.sort((a, b) => a.session_id.localeCompare(b.session_id));
}

export async function searchIndex(
  dir: string,
  query: string,
  options: { limit?: number; kind?: SearchDocKind } = {},
): Promise<SearchHit[]> {
  await ensureIndex(dir);
  const match = ftsQuery(query);
  if (!match) return [];
  const db = await openSqlite(indexDbPath(dir), { readonly: true });
  try {
    const limit = Math.max(1, options.limit ?? 50);
    const rows = options.kind
      ? db
          .prepare(
            `SELECT session_id, trajectory_id, kind, step_id, harness,
                    snippet(search_fts, 5, '', '', '…', 16) AS snippet
             FROM search_fts
             WHERE search_fts MATCH ? AND kind = ?
             LIMIT ?`,
          )
          .all(match, options.kind, limit)
      : db
          .prepare(
            `SELECT session_id, trajectory_id, kind, step_id, harness,
                    snippet(search_fts, 5, '', '', '…', 16) AS snippet
             FROM search_fts
             WHERE search_fts MATCH ?
             LIMIT ?`,
          )
          .all(match, limit);
    return rows.map((row) => ({
      session_id: String(row["session_id"]),
      trajectory_id: String(row["trajectory_id"]),
      kind: String(row["kind"]) as SearchDocKind,
      step_id: row["step_id"] == null || row["step_id"] === "" ? null : Number(row["step_id"]),
      harness: String(row["harness"]),
      snippet: String(row["snippet"] ?? ""),
    }));
  } finally {
    db.close();
  }
}

export async function privatizeIndexFiles(dir: string): Promise<void> {
  await chmod(dir, 0o700).catch(() => undefined);
  for (const name of [INDEX_DB_NAME, `${INDEX_DB_NAME}-wal`, `${INDEX_DB_NAME}-shm`, "index.json"]) {
    await chmod(join(dir, name), 0o600).catch(() => undefined);
  }
}

async function readSchemaVersion(dbPath: string): Promise<number> {
  try {
    const db = await openSqlite(dbPath, { readonly: true });
    try {
      return schemaVersion(db);
    } finally {
      db.close();
    }
  } catch {
    const db = await openSqlite(dbPath);
    try {
      return schemaVersion(db);
    } finally {
      db.close();
    }
  }
}

async function openWriter(dir: string): Promise<SqliteDatabase> {
  const dbPath = indexDbPath(dir);
  const info = await stat(dbPath).catch(() => undefined);
  if (!info) {
    await rebuildIndex(dir);
  }
  const db = await openSqlite(dbPath);
  if (schemaVersion(db) !== INDEX_SCHEMA_VERSION) {
    db.close();
    await rebuildIndex(dir);
    return openSqlite(dbPath);
  }
  return db;
}

function initSchema(db: SqliteDatabase): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY,
      harness TEXT NOT NULL,
      source_path TEXT NOT NULL,
      store_file TEXT NOT NULL,
      cwd TEXT,
      models_json TEXT NOT NULL,
      start_time TEXT,
      end_time TEXT,
      session_json TEXT NOT NULL,
      findings_json TEXT NOT NULL,
      detector_version TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sources (
      path TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      harness TEXT NOT NULL,
      size INTEGER NOT NULL,
      mtime_ms INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      related_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sources_session_id ON sources(session_id);
    CREATE TABLE IF NOT EXISTS findings (
      finding_row INTEGER PRIMARY KEY,
      id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      detector TEXT NOT NULL,
      severity TEXT NOT NULL,
      trajectory_id TEXT NOT NULL,
      finding_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS findings_session_id ON findings(session_id);
    CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
      session_id UNINDEXED,
      trajectory_id UNINDEXED,
      kind UNINDEXED,
      step_id UNINDEXED,
      harness UNINDEXED,
      body,
      tokenize = 'unicode61'
    );
  `);
  db.exec(`PRAGMA user_version = ${INDEX_SCHEMA_VERSION}`);
}

function schemaVersion(db: SqliteDatabase): number {
  const row = db.prepare("PRAGMA user_version").get();
  const value = row ? Object.values(row)[0] : 0;
  return Number(value ?? 0);
}

function setMeta(db: SqliteDatabase, key: string, value: string): void {
  db.prepare("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    value,
  );
}

function getMeta(db: SqliteDatabase, key: string): string | undefined {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
  return row ? String(row["value"]) : undefined;
}

function upsertSessionRow(db: SqliteDatabase, session: NormalizedSession, findings: Finding[], storeFile: string): void {
  const models = [
    ...new Set(session.trajectories.map((trajectory) => trajectory.model).filter((model): model is string => Boolean(model))),
  ];
  const stamps = session.trajectories
    .flatMap((trajectory) => [trajectory.startTime, trajectory.endTime])
    .filter((value): value is string => Boolean(value));
  stamps.sort();
  db.prepare(
    `INSERT INTO sessions(
        session_id, harness, source_path, store_file, cwd, models_json, start_time, end_time,
        session_json, findings_json, detector_version, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        harness = excluded.harness,
        source_path = excluded.source_path,
        store_file = excluded.store_file,
        cwd = excluded.cwd,
        models_json = excluded.models_json,
        start_time = excluded.start_time,
        end_time = excluded.end_time,
        session_json = excluded.session_json,
        findings_json = excluded.findings_json,
        detector_version = excluded.detector_version,
        updated_at = excluded.updated_at`,
  ).run(
    session.sessionId,
    session.harness,
    session.sourcePath,
    storeFile,
    session.cwd ?? null,
    JSON.stringify(models),
    stamps[0] ?? null,
    stamps[stamps.length - 1] ?? null,
    JSON.stringify(session),
    JSON.stringify(findings),
    DETECTOR_SET_VERSION,
    new Date().toISOString(),
  );
  db.prepare("DELETE FROM findings WHERE session_id = ?").run(session.sessionId);
  for (const finding of findings) {
    db.prepare(
      `INSERT INTO findings(id, session_id, detector, severity, trajectory_id, finding_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(finding.id, session.sessionId, finding.detector, finding.severity, finding.trajectoryId, JSON.stringify(finding));
  }
}

function replaceSearchDocs(db: SqliteDatabase, session: NormalizedSession, findings: Finding[]): void {
  db.prepare("DELETE FROM search_fts WHERE session_id = ?").run(session.sessionId);
  const insert = db.prepare(
    "INSERT INTO search_fts(session_id, trajectory_id, kind, step_id, harness, body) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const doc of searchDocsForSession(session, findings)) {
    insert.run(doc.sessionId, doc.trajectoryId, doc.kind, doc.stepId, doc.harness, doc.body);
  }
}

function deleteSessionRows(db: SqliteDatabase, sessionId: string): void {
  db.prepare("DELETE FROM sessions WHERE session_id = ?").run(sessionId);
  db.prepare("DELETE FROM sources WHERE session_id = ?").run(sessionId);
  db.prepare("DELETE FROM findings WHERE session_id = ?").run(sessionId);
  db.prepare("DELETE FROM search_fts WHERE session_id = ?").run(sessionId);
}

async function readStoreIndex(dir: string): Promise<StoreIndex> {
  const { readFile } = await import("node:fs/promises");
  try {
    return JSON.parse(await readFile(join(dir, "index.json"), "utf8")) as StoreIndex;
  } catch (error) {
    throw storeCorruptError(dir, error instanceof Error ? error.message : "index.json is not valid JSON");
  }
}

async function unlinkIfExists(path: string): Promise<void> {
  await unlink(path).catch(() => undefined);
}

export async function listSessionStoreFiles(dir: string): Promise<string[]> {
  const sessionsDir = join(dir, "sessions");
  const entries = await readdir(sessionsDir).catch(() => []);
  return entries.filter((name) => name.endsWith(".atif.jsonl")).map((name) => join(sessionsDir, name));
}

export async function loadSessionFromStoreFile(path: string, sourcePath: string): Promise<NormalizedSession | undefined> {
  const { readFile } = await import("node:fs/promises");
  try {
    return sessionsFromAtifJsonl(await readFile(path, "utf8"), sourcePath)[0];
  } catch {
    return undefined;
  }
}
