import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  Metrics,
  NormalizedSession,
  NormalizedStep,
  NormalizedTrajectory,
  SessionDiagnostics,
} from "../model/types";
import { openSqlite, type SqliteDatabase } from "../store/sqlite";
import { fillAction } from "./canonical-fill";
import { asArray, asBoolean, asNumber, asRecord, asString } from "./jsonl";

export interface OpencodeSessionInfo {
  id: string;
  directory?: string;
  title?: string;
  version?: string;
  parentId?: string;
  agent?: string;
  model?: string;
  timeCreated?: number;
  timeUpdated?: number;
}

export interface OpencodeMessage {
  id: string;
  sessionId: string;
  timeCreated?: number;
  data: Record<string, unknown>;
  parts: Record<string, unknown>[];
}

export interface OpencodeLoadedSession {
  info: OpencodeSessionInfo;
  messages: OpencodeMessage[];
  sourcePath: string;
  children: OpencodeLoadedSession[];
}

const SQLITE_MAGIC = "SQLite format 3";

export function sqliteSessionPath(dbPath: string, sessionId: string): string {
  return `${dbPath}#${sessionId}`;
}

export function parseSqliteSessionPath(path: string): { dbPath: string; sessionId: string } | undefined {
  const hash = path.indexOf("#");
  if (hash <= 0) return undefined;
  const dbPath = path.slice(0, hash);
  const sessionId = path.slice(hash + 1);
  if (dbPath.length === 0 || sessionId.length === 0 || sessionId.includes("#")) return undefined;
  return { dbPath, sessionId };
}

export async function isSqliteFile(path: string): Promise<boolean> {
  try {
    const handle = await readFile(path);
    return handle.subarray(0, 16).toString("utf8").startsWith(SQLITE_MAGIC);
  } catch {
    return false;
  }
}

export function defaultOpencodeRoot(home: string, env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env["XDG_DATA_HOME"];
  if (xdg && xdg.length > 0) return join(xdg, "opencode");
  return join(home, ".local", "share", "opencode");
}

export function resolveOpencodeDbPath(root: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const override = env["OPENCODE_DB"];
  if (!override || override === ":memory:") return undefined;
  if (override.startsWith("/") || /^[A-Za-z]:[\\/]/.test(override)) return override;
  return join(root, override);
}

export async function listOpencodeDatabases(root: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const found: string[] = [];
  const override = resolveOpencodeDbPath(root, env);
  if (override && (await exists(override))) found.push(override);
  const entries = await readdir(root).catch(() => []);
  for (const name of entries) {
    if (!/^opencode(?:-[A-Za-z0-9._-]+)?\.db$/.test(name)) continue;
    const path = join(root, name);
    if (!found.includes(path) && (await exists(path))) found.push(path);
  }
  return found;
}

export async function sqliteRelatedPaths(dbPath: string): Promise<string[]> {
  const related: string[] = [];
  for (const suffix of ["-wal", "-shm"]) {
    const path = `${dbPath}${suffix}`;
    if (await exists(path)) related.push(path);
  }
  return related;
}

export async function listSqliteRootSessions(dbPath: string): Promise<OpencodeSessionInfo[]> {
  const db = await openOpencodeDb(dbPath);
  try {
    const sessions = readSqliteSessions(db);
    const ids = new Set(sessions.map((session) => session.id));
    return sessions.filter((session) => !session.parentId || !ids.has(session.parentId));
  } finally {
    db.close();
  }
}

export async function sqliteSessionPresent(
  dbPath: string,
  sessionId: string,
): Promise<"present" | "missing" | "unreadable"> {
  try {
    const db = await openOpencodeDb(dbPath);
    try {
      const tables = tableNames(db);
      if (tables.has("session_v2")) {
        const row = db.prepare("SELECT id FROM session_v2 WHERE id = ?").get(sessionId);
        if (row) return "present";
      }
      if (tables.has("session")) {
        const row = db.prepare("SELECT id FROM session WHERE id = ?").get(sessionId);
        if (row) return "present";
      }
      return "missing";
    } finally {
      db.close();
    }
  } catch {
    return "unreadable";
  }
}

export async function sourceStillPresent(path: string): Promise<boolean> {
  const sqlite = parseSqliteSessionPath(path);
  if (sqlite && (await isSqliteFile(sqlite.dbPath))) {
    const state = await sqliteSessionPresent(sqlite.dbPath, sqlite.sessionId);
    return state !== "missing";
  }
  return Boolean(await stat(path).catch(() => undefined));
}

export async function listJsonSessions(
  storageRoot: string,
): Promise<{ sessions: Array<{ path: string; info: OpencodeSessionInfo }>; skipped: Array<{ path: string; message: string }> }> {
  const files = await jsonSessionFiles(storageRoot);
  const loaded: Array<{ path: string; info: OpencodeSessionInfo }> = [];
  const skipped: Array<{ path: string; message: string }> = [];
  for (const path of files) {
    try {
      const info = sessionInfoFromJson(await readJson(path), basename(path, ".json"));
      if (info) loaded.push({ path: resolve(path), info });
      else skipped.push({ path, message: `unrecognized opencode session file: ${path}` });
    } catch (error) {
      skipped.push({
        path,
        message: error instanceof Error ? error.message : `corrupt opencode session file: ${path}`,
      });
    }
  }
  const ids = new Set(loaded.map((item) => item.info.id));
  return {
    sessions: loaded.filter((item) => !item.info.parentId || !ids.has(item.info.parentId)),
    skipped,
  };
}

export async function jsonSessionRelatedPaths(sessionPath: string, sessionId: string): Promise<string[]> {
  const storage = storageRootFromSessionPath(sessionPath);
  if (!storage) return [];
  const related: string[] = [];
  await collectJsonDependencies(storage, sessionId, related, new Set());
  return [...new Set(related)];
}

async function collectJsonDependencies(
  storage: string,
  sessionId: string,
  related: string[],
  seen: Set<string>,
): Promise<void> {
  if (!isSafePathComponent(sessionId) || seen.has(sessionId)) return;
  seen.add(sessionId);
  const messageFiles = [
    ...(await walkFiles(safeJoin(storage, "message", sessionId))),
    ...(await walkFiles(safeJoin(storage, "session", "message", sessionId))),
  ];
  related.push(...messageFiles);
  for (const messagePath of messageFiles.filter((path) => path.endsWith(".json"))) {
    const messageId = basename(messagePath, ".json");
    if (!isSafePathComponent(messageId)) continue;
    related.push(...(await walkFiles(safeJoin(storage, "part", messageId))));
    related.push(...(await walkFiles(safeJoin(storage, "part", sessionId, messageId))));
    related.push(...(await walkFiles(safeJoin(storage, "session", "part", sessionId, messageId))));
  }
  for (const childPath of await jsonChildSessionFiles(storage, sessionId)) {
    related.push(childPath);
    try {
      const info = sessionInfoFromJson(await readJson(childPath), basename(childPath, ".json"));
      if (info) await collectJsonDependencies(storage, info.id, related, seen);
    } catch {
      // Skip unreadable child metadata; the parent fingerprint still includes the child file.
    }
  }
}

export async function loadOpencodeSession(path: string): Promise<NormalizedSession> {
  const sqlite = parseSqliteSessionPath(path);
  if (sqlite) {
    const loaded = await loadSqliteTree(sqlite.dbPath, sqlite.sessionId);
    return parseOpencodeLoaded(loaded);
  }
  if (await isSqliteFile(path)) {
    const roots = await listSqliteRootSessions(path);
    if (roots.length === 1) {
      return parseOpencodeLoaded(await loadSqliteTree(path, roots[0]!.id));
    }
    throw new Error(`opencode database contains ${roots.length} root sessions; discover sessions individually: ${path}`);
  }
  const loaded = await loadJsonTree(path);
  return parseOpencodeLoaded(loaded);
}

export function parseOpencodeLoaded(loaded: OpencodeLoadedSession): NormalizedSession {
  const diagnostics: SessionDiagnostics = {
    tornFinalLine: false,
    skippedBlank: 0,
    skippedMalformed: 0,
    warnings: [],
  };
  const root = foldSession(loaded, diagnostics);
  const trajectories: NormalizedTrajectory[] = [root];
  attachChildren(loaded, root, trajectories, diagnostics);
  return {
    sessionId: loaded.info.id,
    harness: "opencode",
    cwd: loaded.info.directory,
    sourcePath: loaded.sourcePath,
    trajectories,
    diagnostics,
  };
}

async function loadSqliteTree(dbPath: string, sessionId: string): Promise<OpencodeLoadedSession> {
  const db = await openOpencodeDb(dbPath);
  try {
    return readSqliteTree(db, dbPath, sessionId, new Set());
  } finally {
    db.close();
  }
}

async function loadJsonTree(sessionPath: string): Promise<OpencodeLoadedSession> {
  return readJsonTree(sessionPath, new Set());
}

async function openOpencodeDb(dbPath: string): Promise<SqliteDatabase> {
  const db = await openSqlite(dbPath, { readonly: true });
  db.exec("PRAGMA query_only = ON");
  return db;
}

function readSqliteTree(
  db: SqliteDatabase,
  dbPath: string,
  sessionId: string,
  seen: Set<string>,
): OpencodeLoadedSession {
  if (seen.has(sessionId)) {
    throw new Error(`cyclic opencode session parent chain at ${sessionId}`);
  }
  seen.add(sessionId);
  const sessions = readSqliteSessions(db);
  const info = sessions.find((session) => session.id === sessionId);
  if (!info) throw new Error(`opencode session ${sessionId} not found in ${dbPath}`);
  const children = sessions
    .filter((session) => session.parentId === sessionId)
    .map((session) => readSqliteTree(db, dbPath, session.id, seen));
  return {
    info,
    messages: readSqliteMessages(db, sessionId),
    sourcePath: sqliteSessionPath(dbPath, sessionId),
    children,
  };
}

function readSqliteSessions(db: SqliteDatabase): OpencodeSessionInfo[] {
  const tables = tableNames(db);
  const rows: Record<string, unknown>[] = [];
  if (tables.has("session_v2")) {
    rows.push(...db.prepare("SELECT * FROM session_v2").all());
  }
  if (tables.has("session")) {
    for (const row of db.prepare("SELECT * FROM session").all()) {
      const id = asString(row["id"]);
      if (id && !rows.some((item) => asString(item["id"]) === id)) rows.push(row);
    }
  }
  return rows.map(sessionInfoFromRow).filter((item): item is OpencodeSessionInfo => Boolean(item));
}

function readSqliteMessages(db: SqliteDatabase, sessionId: string): OpencodeMessage[] {
  const tables = tableNames(db);
  if (tables.has("session_message")) {
    const v2 = db
      .prepare("SELECT * FROM session_message WHERE session_id = ? ORDER BY seq ASC, time_created ASC, id ASC")
      .all(sessionId);
    if (v2.length > 0) return hydrateV2Messages(db, tables, sessionId, v2);
  }
  if (!tables.has("message")) return [];
  const messages = db
    .prepare("SELECT * FROM message WHERE session_id = ? ORDER BY time_created ASC, id ASC")
    .all(sessionId);
  const parts = tables.has("part")
    ? db.prepare("SELECT * FROM part WHERE session_id = ? ORDER BY id ASC").all(sessionId)
    : [];
  const partsByMessage = groupParts(parts);
  return messages.map((row) => {
    const id = asString(row["id"]) ?? "";
    return {
      id,
      sessionId,
      timeCreated: asNumber(row["time_created"]),
      data: parseJsonColumn(row["data"]),
      parts: partsByMessage.get(id) ?? [],
    };
  });
}

function hydrateV2Messages(
  db: SqliteDatabase,
  tables: Set<string>,
  sessionId: string,
  rows: Record<string, unknown>[],
): OpencodeMessage[] {
  const partRows = tables.has("session_part")
    ? db
        .prepare("SELECT * FROM session_part WHERE session_id = ? ORDER BY message_id ASC, ordinal ASC")
        .all(sessionId)
    : [];
  const partsByMessage = new Map<string, Record<string, unknown>[]>();
  for (const row of partRows) {
    const messageId = asString(row["message_id"]);
    if (!messageId) continue;
    const data = parseJsonColumn(row["data"]);
    const list = partsByMessage.get(messageId) ?? [];
    list.push(data);
    partsByMessage.set(messageId, list);
  }
  return rows.map((row) => {
    const id = asString(row["id"]) ?? "";
    const type = asString(row["type"]);
    const data = parseJsonColumn(row["data"]);
    if (type && data["type"] === undefined) data["type"] = type;
    if (data["id"] === undefined) data["id"] = id;
    const inline = asArray(data["content"])?.map(asRecord).filter(Boolean) as Record<string, unknown>[] | undefined;
    return {
      id,
      sessionId,
      timeCreated: asNumber(row["time_created"]),
      data,
      parts: partsByMessage.get(id) ?? inline ?? [],
    };
  });
}

async function readJsonTree(sessionPath: string, seen: Set<string>): Promise<OpencodeLoadedSession> {
  sessionPath = resolve(sessionPath);
  const raw = await readJson(sessionPath);
  const info = sessionInfoFromJson(raw, basename(sessionPath, ".json"));
  if (!info) throw new Error(`unrecognized opencode session file: ${sessionPath}`);
  if (seen.has(info.id)) throw new Error(`cyclic opencode session parent chain at ${info.id}`);
  seen.add(info.id);
  const storage = storageRootFromSessionPath(sessionPath);
  const messages = storage ? await readJsonMessages(storage, info.id) : [];
  const childFiles = storage ? await jsonChildSessionFiles(storage, info.id) : [];
  const children: OpencodeLoadedSession[] = [];
  for (const childPath of childFiles) {
    children.push(await readJsonTree(childPath, seen));
  }
  return { info, messages, sourcePath: sessionPath, children };
}

async function readJsonMessages(storage: string, sessionId: string): Promise<OpencodeMessage[]> {
  if (!isSafePathComponent(sessionId)) return [];
  const dirs = [safeJoin(storage, "message", sessionId), safeJoin(storage, "session", "message", sessionId)];
  const files: string[] = [];
  for (const dir of dirs) files.push(...(await walkFiles(dir)));
  const messages: OpencodeMessage[] = [];
  for (const path of files.filter((file) => file.endsWith(".json"))) {
    const data = asRecord(await readJson(path));
    if (!data) continue;
    const id = asString(data["id"]) ?? basename(path, ".json");
    if (!isSafePathComponent(id)) continue;
    const parts = await readJsonParts(storage, sessionId, id, data);
    messages.push({
      id,
      sessionId,
      timeCreated: timeCreated(data),
      data,
      parts,
    });
  }
  messages.sort((a, b) => (a.timeCreated ?? 0) - (b.timeCreated ?? 0) || a.id.localeCompare(b.id));
  return messages;
}

async function readJsonParts(
  storage: string,
  sessionId: string,
  messageId: string,
  data: Record<string, unknown>,
): Promise<Record<string, unknown>[]> {
  if (!isSafePathComponent(sessionId) || !isSafePathComponent(messageId)) return [];
  const dirs = [
    safeJoin(storage, "part", messageId),
    safeJoin(storage, "part", sessionId, messageId),
    safeJoin(storage, "session", "part", sessionId, messageId),
  ];
  const parts: Record<string, unknown>[] = [];
  for (const dir of dirs) {
    for (const path of await walkFiles(dir)) {
      if (!path.endsWith(".json")) continue;
      const part = asRecord(await readJson(path));
      if (part) parts.push(part);
    }
  }
  if (parts.length > 0) {
    parts.sort((a, b) => (asString(a["id"]) ?? "").localeCompare(asString(b["id"]) ?? ""));
    return parts;
  }
  const inline = asArray(data["parts"]) ?? asArray(data["content"]);
  return (inline ?? []).map(asRecord).filter(Boolean) as Record<string, unknown>[];
}

function foldSession(loaded: OpencodeLoadedSession, diagnostics: SessionDiagnostics): NormalizedTrajectory {
  const steps: NormalizedStep[] = [];
  let stepId = 0;
  let status = "completed";
  let model = loaded.info.model;
  const push = (step: Omit<NormalizedStep, "stepId">): NormalizedStep => {
    stepId += 1;
    const full = { ...step, stepId };
    steps.push(full);
    return full;
  };

  for (const message of loaded.messages) {
    const type = messageType(message);
    if (type === "user") {
      const text = userText(message);
      if (!text && !message.parts.some((part) => asString(part["type"]) === "compaction")) continue;
      const compaction = message.parts.find((part) => asString(part["type"]) === "compaction");
      if (compaction) {
        push({
          source: "system",
          text: "",
          actions: [],
          startTime: isoTime(message.timeCreated ?? timeValue(message.data)),
          compaction: {
            trigger: asBoolean(compaction["auto"]) === false ? "manual" : "limit",
          },
          eventIds: [message.id],
        });
      }
      if (text) {
        push({
          source: "user",
          text,
          actions: [],
          startTime: isoTime(message.timeCreated ?? timeValue(message.data)),
          eventIds: [message.id],
        });
      }
      continue;
    }

    if (type === "compaction") {
      const summary = asString(message.data["summary"]) ?? "";
      const reason = asString(message.data["reason"]);
      push({
        source: "system",
        text: summary,
        actions: [],
        startTime: isoTime(message.timeCreated ?? timeValue(message.data)),
        metrics: metricsFromTokens(asRecord(message.data["tokens"]), asNumber(message.data["cost"])),
        compaction: {
          trigger: reason === "manual" ? "manual" : "limit",
          summary,
        },
        eventIds: [message.id],
      });
      continue;
    }

    if (type === "assistant" || message.data["role"] === "assistant") {
      const summary = asBoolean(message.data["summary"]) === true;
      const folded = foldAssistant(message, loaded.info.directory);
      model = folded.model ?? model;
      if (folded.aborted) status = "cancelled";
      if (folded.failed) status = status === "cancelled" ? status : "failed";
      if (summary) {
        const previous = steps[steps.length - 1];
        if (previous?.compaction && !previous.compaction.summary) {
          previous.text = folded.text;
          previous.compaction.summary = folded.text;
          previous.metrics = folded.metrics ?? previous.metrics;
          previous.model = folded.model ?? previous.model;
          continue;
        }
        push({
          source: "system",
          text: folded.text,
          actions: [],
          metrics: folded.metrics,
          model: folded.model,
          startTime: folded.startTime,
          endTime: folded.endTime,
          compaction: { trigger: "limit", summary: folded.text },
          eventIds: [message.id],
        });
        continue;
      }
      push({
        source: "agent",
        text: folded.text,
        reasoning: folded.reasoning,
        actions: folded.actions,
        metrics: folded.metrics,
        model: folded.model,
        stopReason: folded.stopReason,
        startTime: folded.startTime,
        endTime: folded.endTime,
        eventIds: [message.id],
      });
      continue;
    }

    if (type === "shell") {
      const command = asString(message.data["command"]) ?? "";
      const output = asRecord(message.data["output"]);
      const exitCode = asNumber(message.data["exit"]);
      const shellStatus = asString(message.data["status"]);
      push({
        source: "agent",
        text: "",
        actions: [
          fillAction(
            {
              actionId: asString(message.data["shellID"]) ?? message.id,
              name: "shell",
              arguments: { command },
              outputText: asString(output?.["output"]) ?? "",
              errored: shellStatus === "failed" || shellStatus === "timeout" || shellStatus === "killed" || (exitCode !== undefined && exitCode !== 0),
              command,
              exitCode,
            },
            loaded.info.directory,
          ),
        ],
        startTime: isoTime(message.timeCreated ?? timeValue(message.data)),
        eventIds: [message.id],
      });
      continue;
    }

    if (type === "idle") {
      const outcome = asString(message.data["outcome"]);
      if (outcome === "interrupted") status = "cancelled";
      if (outcome === "failed") status = "failed";
      continue;
    }

    if (type === "system" || type === "synthetic" || type === "skill") {
      const text = asString(message.data["text"]) ?? "";
      if (!text) continue;
      push({
        source: "system",
        text,
        actions: [],
        startTime: isoTime(message.timeCreated ?? timeValue(message.data)),
        eventIds: [message.id],
      });
    }
  }

  if (steps.length === 0) {
    diagnostics.warnings.push(`opencode session ${loaded.info.id} contained no readable messages`);
  }

  return {
    trajectoryId: loaded.info.id,
    sessionId: loaded.info.id,
    harness: "opencode",
    cwd: loaded.info.directory,
    model,
    agentName: loaded.info.agent ?? "opencode",
    steps,
    status,
    sourcePath: loaded.sourcePath,
    startTime: steps[0]?.startTime ?? isoTime(loaded.info.timeCreated),
    endTime: steps[steps.length - 1]?.endTime ?? isoTime(loaded.info.timeUpdated),
  };
}

function foldAssistant(
  message: OpencodeMessage,
  cwd?: string,
): {
  text: string;
  reasoning?: string;
  actions: ReturnType<typeof fillAction>[];
  metrics?: Metrics;
  model?: string;
  stopReason?: string;
  startTime?: string;
  endTime?: string;
  aborted: boolean;
  failed: boolean;
} {
  const texts: string[] = [];
  const reasoning: string[] = [];
  const actions: ReturnType<typeof fillAction>[] = [];
  for (const part of message.parts) {
    const type = asString(part["type"]);
    if (type === "text" && asBoolean(part["ignored"]) !== true && asBoolean(part["synthetic"]) !== true) {
      const text = asString(part["text"]);
      if (text) texts.push(text);
    } else if (type === "reasoning") {
      const text = asString(part["text"]);
      if (text) reasoning.push(text);
    } else if (type === "tool") {
      actions.push(toolAction(part, cwd));
    } else if (type === "subtask") {
      actions.push(
        fillAction(
          {
            actionId: asString(part["id"]) ?? `${message.id}-subtask`,
            name: "task",
            arguments: {
              prompt: asString(part["prompt"]),
              description: asString(part["description"]),
              agent: asString(part["agent"]),
            },
            outputText: "",
            errored: false,
          },
          cwd,
        ),
      );
    }
  }
  if (texts.length === 0) {
    const direct = asString(message.data["text"]);
    if (direct) texts.push(direct);
  }
  const error = asRecord(message.data["error"]);
  const errorName = asString(error?.["name"]);
  const tokens = asRecord(message.data["tokens"]) ?? stepFinishTokens(message.parts);
  const cost = asNumber(message.data["cost"]) ?? stepFinishCost(message.parts);
  const time = asRecord(message.data["time"]);
  return {
    text: texts.join("\n"),
    reasoning: reasoning.length > 0 ? reasoning.join("\n") : undefined,
    actions,
    metrics: metricsFromTokens(tokens, cost),
    model: modelId(message.data),
    stopReason: asString(message.data["finish"]),
    startTime: isoTime(time?.["created"] ?? message.timeCreated),
    endTime: isoTime(time?.["completed"] ?? time?.["created"] ?? message.timeCreated),
    aborted: errorName === "MessageAbortedError",
    failed: Boolean(error) && errorName !== "MessageAbortedError",
  };
}

function toolAction(part: Record<string, unknown>, cwd?: string): ReturnType<typeof fillAction> {
  const state = asRecord(part["state"]) ?? {};
  const input = normalizeToolInput(asRecord(state["input"]) ?? {});
  const status = asString(state["status"]);
  const metadata = asRecord(state["metadata"]);
  const exitCode = asNumber(metadata?.["exit"]) ?? asNumber(metadata?.["exitCode"]);
  const outputText = toolOutput(state);
  const errored = status === "error" || (exitCode !== undefined && exitCode !== 0);
  const name = asString(part["tool"]) ?? asString(part["name"]) ?? "unknown";
  return fillAction(
    {
      actionId: asString(part["callID"]) ?? asString(part["id"]) ?? "tool",
      name,
      arguments: input,
      outputText,
      errored,
      exitCode,
    },
    cwd,
  );
}

function attachChildren(
  loaded: OpencodeLoadedSession,
  parent: NormalizedTrajectory,
  trajectories: NormalizedTrajectory[],
  diagnostics: SessionDiagnostics,
): void {
  for (const child of loaded.children) {
    const trajectory = foldSession(child, diagnostics);
    trajectory.sessionId = parent.sessionId;
    trajectory.parentTrajectoryId = parent.trajectoryId;
    trajectory.parentReason = "subagent";
    const spawn = findSpawnAction(parent, child.info.id) ?? firstUnlinkedSpawn(parent);
    if (spawn) {
      spawn.childTrajectoryId = trajectory.trajectoryId;
      trajectory.parentStepId = parent.steps.find((step) => step.actions.includes(spawn))?.stepId;
    }
    parent.childTrajectoryIds = [...(parent.childTrajectoryIds ?? []), trajectory.trajectoryId];
    trajectories.push(trajectory);
    attachChildren(child, trajectory, trajectories, diagnostics);
  }
}

function findSpawnAction(trajectory: NormalizedTrajectory, childId: string) {
  for (const step of trajectory.steps) {
    for (const action of step.actions) {
      const blob = JSON.stringify(action.arguments) + action.outputText;
      if (blob.includes(childId)) return action;
    }
  }
  return undefined;
}

function firstUnlinkedSpawn(trajectory: NormalizedTrajectory) {
  for (const step of trajectory.steps) {
    for (const action of step.actions) {
      if (action.canonicalType === "subagent" && !action.childTrajectoryId) return action;
    }
  }
  return undefined;
}

function messageType(message: OpencodeMessage): string {
  return asString(message.data["type"]) ?? asString(message.data["role"]) ?? "unknown";
}

function userText(message: OpencodeMessage): string {
  const direct = asString(message.data["text"]);
  const parts = message.parts
    .filter((part) => asString(part["type"]) === "text" && asBoolean(part["ignored"]) !== true)
    .map((part) => asString(part["text"]) ?? "")
    .filter(Boolean);
  return [direct, ...parts].filter(Boolean).join("\n");
}

function metricsFromTokens(tokens: Record<string, unknown> | undefined, cost: number | undefined): Metrics | undefined {
  if (!tokens && cost === undefined) return undefined;
  const cache = asRecord(tokens?.["cache"]);
  const input = asNumber(tokens?.["input"]) ?? 0;
  const output = asNumber(tokens?.["output"]) ?? 0;
  const reasoning = asNumber(tokens?.["reasoning"]);
  const cacheRead = asNumber(cache?.["read"]) ?? asNumber(tokens?.["cache_read"]);
  const cacheWrite = asNumber(cache?.["write"]) ?? asNumber(tokens?.["cache_write"]);
  const metrics: Metrics = {};
  if (tokens) {
    metrics.inputTokens = input + (cacheRead ?? 0) + (cacheWrite ?? 0);
    metrics.outputTokens = output + (reasoning ?? 0);
    if (cacheRead !== undefined) metrics.cacheReadTokens = cacheRead;
    if (cacheWrite !== undefined) metrics.cacheWriteTokens = cacheWrite;
    if (reasoning !== undefined) metrics.reasoningTokens = reasoning;
  }
  if (cost !== undefined) {
    metrics.costUsd = cost;
    metrics.costSource = "reported";
  }
  return metrics;
}

function normalizeToolInput(input: Record<string, unknown>): Record<string, unknown> {
  const next = { ...input };
  if (typeof next["filePath"] === "string" && next["path"] === undefined) next["path"] = next["filePath"];
  if (typeof next["patchText"] === "string" && next["patch"] === undefined) next["patch"] = next["patchText"];
  return next;
}

function toolOutput(state: Record<string, unknown>): string {
  if (typeof state["output"] === "string") return state["output"];
  if (typeof state["error"] === "string") return state["error"];
  const error = asRecord(state["error"]);
  if (error) return asString(error["message"]) ?? JSON.stringify(error);
  const content = asArray(state["content"]) ?? [];
  return content
    .map((item) => {
      const record = asRecord(item);
      return asString(record?.["text"]) ?? "";
    })
    .filter(Boolean)
    .join("\n");
}

function stepFinishTokens(parts: Record<string, unknown>[]): Record<string, unknown> | undefined {
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]!;
    if (asString(part["type"]) === "step-finish") return asRecord(part["tokens"]);
  }
  return undefined;
}

function stepFinishCost(parts: Record<string, unknown>[]): number | undefined {
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]!;
    if (asString(part["type"]) === "step-finish") return asNumber(part["cost"]);
  }
  return undefined;
}

function modelId(data: Record<string, unknown>): string | undefined {
  const direct = asString(data["modelID"]) ?? asString(data["modelId"]);
  if (direct) return direct;
  const model = asRecord(data["model"]);
  return asString(model?.["id"]) ?? asString(model?.["modelID"]);
}

function sessionInfoFromRow(row: Record<string, unknown>): OpencodeSessionInfo | undefined {
  const id = asString(row["id"]);
  if (!id) return undefined;
  const model = parseMaybeJson(row["model"]);
  return {
    id,
    directory: asString(row["directory"]),
    title: asString(row["title"]),
    version: asString(row["version"]),
    parentId: asString(row["parent_id"]) ?? undefined,
    agent: asString(row["agent"]),
    model: asString(asRecord(model)?.["id"]) ?? asString(model),
    timeCreated: asNumber(row["time_created"]),
    timeUpdated: asNumber(row["time_updated"]),
  };
}

function sessionInfoFromJson(value: unknown, fallbackId: string): OpencodeSessionInfo | undefined {
  const data = asRecord(value);
  if (!data) return undefined;
  const id = asString(data["id"]) ?? fallbackId;
  if (!id) return undefined;
  const time = asRecord(data["time"]);
  return {
    id,
    directory: asString(data["directory"]),
    title: asString(data["title"]),
    version: asString(data["version"]),
    parentId: asString(data["parentID"]) ?? asString(data["parent_id"]),
    agent: asString(data["agent"]),
    model: asString(asRecord(data["model"])?.["id"]) ?? asString(data["modelID"]),
    timeCreated: asNumber(time?.["created"]) ?? asNumber(data["time_created"]),
    timeUpdated: asNumber(time?.["updated"]) ?? asNumber(data["time_updated"]),
  };
}

function parseJsonColumn(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return asRecord(JSON.parse(value)) ?? {};
    } catch {
      return {};
    }
  }
  return asRecord(value) ?? {};
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function groupParts(rows: Record<string, unknown>[]): Map<string, Record<string, unknown>[]> {
  const map = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) {
    const messageId = asString(row["message_id"]);
    if (!messageId) continue;
    const data = parseJsonColumn(row["data"]);
    if (data["id"] === undefined && row["id"] !== undefined) data["id"] = row["id"];
    const list = map.get(messageId) ?? [];
    list.push(data);
    map.set(messageId, list);
  }
  return map;
}

function tableNames(db: SqliteDatabase): Set<string> {
  return new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => asString(row["name"]))
      .filter((name): name is string => Boolean(name)),
  );
}

async function jsonSessionFiles(storageRoot: string): Promise<string[]> {
  const files: string[] = [];
  const sessionDir = join(storageRoot, "session");
  files.push(...(await walkFiles(join(sessionDir, "info"))).filter((path) => path.endsWith(".json")));
  const projects = await readdir(sessionDir, { withFileTypes: true }).catch(() => []);
  for (const entry of projects) {
    if (!entry.isDirectory() || entry.name === "info" || entry.name === "message" || entry.name === "part") continue;
    files.push(...(await walkFiles(join(sessionDir, entry.name))).filter((path) => path.endsWith(".json")));
  }
  return files;
}

async function jsonChildSessionFiles(storage: string, parentId: string): Promise<string[]> {
  const files = await jsonSessionFiles(storage);
  const children: string[] = [];
  for (const path of files) {
    const info = sessionInfoFromJson(await readJson(path), basename(path, ".json"));
    if (info?.parentId === parentId) children.push(resolve(path));
  }
  return children;
}

export function storageRootFromSessionPath(sessionPath: string): string | undefined {
  const absolute = resolve(sessionPath);
  const normalized = absolute.replace(/\\/g, "/");
  const marker = "/storage/session/";
  const index = normalized.lastIndexOf(marker);
  if (index >= 0) return absolute.slice(0, index + "/storage".length);
  const storageSession = `${sep}session${sep}`;
  const sessionIndex = absolute.lastIndexOf(storageSession);
  if (sessionIndex >= 0 && basename(dirname(absolute.slice(0, sessionIndex + 1))) === "storage") {
    return absolute.slice(0, sessionIndex);
  }
  return undefined;
}

export async function findOpencodeStorageRoot(path: string): Promise<string | undefined> {
  const root = resolve(path);
  if (await exists(join(root, "storage", "session"))) return join(root, "storage");
  if (await exists(join(root, "session"))) return root;
  return undefined;
}

function isSafePathComponent(value: string): boolean {
  return value.length > 0 && value !== "." && value !== ".." && !value.includes("/") && !value.includes("\\") && !value.includes("\0");
}

function safeJoin(root: string, ...parts: string[]): string {
  if (parts.some((part) => !isSafePathComponent(part))) return join(root, "__invalid_opencode_path__");
  const resolvedRoot = resolve(root);
  const target = resolve(resolvedRoot, ...parts);
  const rel = relative(resolvedRoot, target);
  if (rel.startsWith("..") || isAbsolute(rel)) return join(resolvedRoot, "__invalid_opencode_path__");
  return target;
}

async function walkFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walkFiles(path)));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

async function exists(path: string): Promise<boolean> {
  return Boolean(await stat(path).catch(() => undefined));
}

function timeCreated(data: Record<string, unknown>): number | undefined {
  return asNumber(asRecord(data["time"])?.["created"]) ?? asNumber(data["time_created"]);
}

function timeValue(data: Record<string, unknown>): unknown {
  return asRecord(data["time"])?.["created"] ?? data["time_created"];
}

function isoTime(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value === "string" && value.length > 0) {
    if (/^\d+$/.test(value)) return isoTime(Number(value));
    return value;
  }
  return undefined;
}
