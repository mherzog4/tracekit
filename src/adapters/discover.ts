import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { missingPathError } from "../cli/errors";
import { readFirstNonEmptyLine, readSessionTextStreamed } from "../io/lines";
import type { HarnessName } from "../model/types";
import { defaultHarnesses } from "./registry";
import {
  defaultOpencodeRoot,
  findOpencodeStorageRoot,
  isSqliteFile,
  jsonSessionRelatedPaths,
  listJsonSessions,
  listOpencodeDatabases,
  listSqliteRootSessions,
  parseSqliteSessionPath,
  sqliteRelatedPaths,
  sqliteSessionPath,
  storageRootFromSessionPath,
} from "./opencode";

export interface DiscoveredSession {
  harness: HarnessName;
  path: string;
  relatedPaths: string[];
}

export interface DiscoverSkip {
  path: string;
  code: "corrupt" | "unrecognized";
  message: string;
}

export interface DiscoverResult {
  sessions: DiscoveredSession[];
  skipped: DiscoverSkip[];
}

export interface DiscoverOptions {
  home?: string;
  harnesses?: HarnessName[];
  paths?: string[];
  claudeRoot?: string;
  codexRoot?: string;
  piRoot?: string;
  opencodeRoot?: string;
}

export async function discoverSessions(options: DiscoverOptions = {}): Promise<DiscoveredSession[]> {
  return (await discoverSessionsDetailed(options)).sessions;
}

export async function discoverSessionsDetailed(options: DiscoverOptions = {}): Promise<DiscoverResult> {
  const skipped: DiscoverSkip[] = [];
  if (options.paths && options.paths.length > 0) {
    const found: DiscoveredSession[] = [];
    for (const path of options.paths) {
      const info = await stat(path).catch(() => undefined);
      if (!info) throw missingPathError(path);
      found.push(...(await discoverFromExplicitPath(path, options, skipped)));
    }
    return { sessions: dedupe(found), skipped };
  }

  const home = options.home ?? homedir();
  const harnesses = options.harnesses ?? defaultHarnesses();
  const found: DiscoveredSession[] = [];
  if (harnesses.includes("claude-code")) {
    found.push(
      ...(await discoverClaude(options.claudeRoot ?? process.env["CLAUDE_CONFIG_DIR"] ?? join(home, ".claude"))),
    );
  }
  if (harnesses.includes("codex-cli")) {
    found.push(
      ...(await discoverCodex(options.codexRoot ?? process.env["CODEX_HOME"] ?? join(home, ".codex"))),
    );
  }
  if (harnesses.includes("pi")) {
    found.push(...(await discoverPi(options.piRoot ?? join(home, ".pi", "agent"))));
  }
  if (harnesses.includes("opencode")) {
    found.push(...(await discoverOpencode(options.opencodeRoot ?? defaultOpencodeRoot(home))));
  }
  return { sessions: dedupe(found), skipped };
}

export async function readSessionText(path: string): Promise<string> {
  return readSessionTextStreamed(path);
}

export function isClaudeSubagentPath(path: string): boolean {
  return /(?:^|[\\/])subagents(?:[\\/]|$)/i.test(path);
}

async function discoverFromExplicitPath(
  path: string,
  options: DiscoverOptions,
  skipped: DiscoverSkip[],
): Promise<DiscoveredSession[]> {
  const info = await stat(path).catch(() => undefined);
  if (!info) return [];
  if (info.isFile()) {
    const sqlite = parseSqliteSessionPath(path);
    if (sqlite) {
      if (options.harnesses && !options.harnesses.includes("opencode")) return [];
      return [
        {
          harness: "opencode",
          path,
          relatedPaths: await sqliteRelatedPaths(sqlite.dbPath),
        },
      ];
    }
    if (path.endsWith(".db") || (await isSqliteFile(path))) {
      if (options.harnesses && !options.harnesses.includes("opencode")) return [];
      return discoverOpencodeDatabase(path);
    }
    if (path.endsWith(".json") && storageRootFromSessionPath(path)) {
      if (options.harnesses && !options.harnesses.includes("opencode")) return [];
      return discoverOpencodeJsonFile(path);
    }
    const sniffed = await sniffHarnessDetailed(path);
    const harness = sniffed.harness ?? inferHarness(path, options.harnesses);
    if (!harness) {
      skipped.push({
        path,
        code: sniffed.corrupt ? "corrupt" : "unrecognized",
        message: sniffed.corrupt ? `corrupt session file: ${path}` : `unrecognized session file: ${path}`,
      });
      return [];
    }
    if (options.harnesses && !options.harnesses.includes(harness)) return [];
    const related = harness === "claude-code" ? await claudeRelated(path) : [];
    return [{ harness, path, relatedPaths: related }];
  }
  if (await isClaudeRoot(path)) {
    return discoverClaude(path);
  }
  if (await isCodexRoot(path)) {
    return discoverCodex(path);
  }
  if (await isPiRoot(path)) {
    return discoverPi(path);
  }
  if (await isOpencodeRoot(path)) {
    return discoverOpencode(path);
  }
  const files = await walk(path);
  const found: DiscoveredSession[] = [];
  for (const file of files) {
    if (file.endsWith(".db") || (file.endsWith(".json") && storageRootFromSessionPath(file))) {
      if (options.harnesses && !options.harnesses.includes("opencode")) continue;
      if (file.endsWith(".db")) found.push(...(await discoverOpencodeDatabase(file)));
      else found.push(...(await discoverOpencodeJsonFile(file)));
      continue;
    }
    if (!/\.jsonl(?:\.zst)?$/.test(file)) continue;
    if (isClaudeSubagentPath(file)) continue;
    const sniffed = await sniffHarnessDetailed(file);
    const harness = sniffed.harness ?? inferHarness(file, options.harnesses);
    if (!harness) {
      skipped.push({
        path: file,
        code: sniffed.corrupt ? "corrupt" : "unrecognized",
        message: sniffed.corrupt ? `corrupt session file: ${file}` : `unrecognized session file: ${file}`,
      });
      continue;
    }
    if (options.harnesses && !options.harnesses.includes(harness)) continue;
    const related = harness === "claude-code" ? await claudeRelated(file) : [];
    found.push({ harness, path: file, relatedPaths: related });
  }
  return found;
}

async function isClaudeRoot(path: string): Promise<boolean> {
  return path.endsWith(".claude") || (await exists(join(path, "projects")));
}

async function isCodexRoot(path: string): Promise<boolean> {
  if (path.endsWith(".codex")) return true;
  return (await exists(join(path, "sessions"))) && (await exists(join(path, "archived_sessions")));
}

async function isPiRoot(path: string): Promise<boolean> {
  if (path.endsWith("/.pi/agent") || path.endsWith("/.pi") || path.endsWith("\\.pi\\agent") || path.endsWith("\\.pi")) {
    return true;
  }
  const sessions = join(path, "sessions");
  if (!(await exists(sessions))) return false;
  const entries = await readdir(sessions).catch(() => []);
  return entries.some((name) => name.startsWith("--"));
}

async function discoverClaude(root: string): Promise<DiscoveredSession[]> {
  const projects = join(root, "projects");
  if (!(await exists(projects))) return [];
  const files = await walk(projects);
  const found: DiscoveredSession[] = [];
  for (const file of files) {
    if (!file.endsWith(".jsonl")) continue;
    if (isClaudeSubagentPath(file)) continue;
    found.push({
      harness: "claude-code",
      path: file,
      relatedPaths: await claudeRelated(file),
    });
  }
  return found;
}

async function claudeRelated(sessionPath: string): Promise<string[]> {
  const dir = sessionPath.replace(/\.jsonl$/i, "");
  const subagents = join(dir, "subagents");
  if (!(await exists(subagents))) return [];
  const files = await walk(subagents);
  return files.filter((file) => file.endsWith(".jsonl") || file.endsWith(".meta.json"));
}

async function discoverCodex(root: string): Promise<DiscoveredSession[]> {
  const found: DiscoveredSession[] = [];
  for (const dir of [join(root, "sessions"), join(root, "archived_sessions")]) {
    if (!(await exists(dir))) continue;
    const files = await walk(dir);
    for (const file of files) {
      if (/rollout-.*\.jsonl(?:\.zst)?$/.test(file)) {
        found.push({ harness: "codex-cli", path: file, relatedPaths: [] });
      }
    }
  }
  return found;
}

async function discoverPi(root: string): Promise<DiscoveredSession[]> {
  const sessions = join(root, "sessions");
  if (!(await exists(sessions))) return [];
  const files = await walk(sessions);
  return files
    .filter((file) => file.endsWith(".jsonl"))
    .map((file) => ({ harness: "pi" as const, path: file, relatedPaths: [] }));
}

async function isOpencodeRoot(path: string): Promise<boolean> {
  const normalized = path.replace(/\\/g, "/");
  if (normalized.endsWith("/opencode") || normalized.endsWith("/.local/share/opencode")) return true;
  if ((await listOpencodeDatabases(path)).length > 0) return true;
  return Boolean(await findOpencodeStorageRoot(path));
}

async function discoverOpencode(root: string): Promise<DiscoveredSession[]> {
  const found: DiscoveredSession[] = [];
  const seen = new Set<string>();
  for (const dbPath of await listOpencodeDatabases(root)) {
    for (const session of await discoverOpencodeDatabase(dbPath)) {
      found.push(session);
      const parsed = parseSqliteSessionPath(session.path);
      if (parsed) seen.add(parsed.sessionId);
    }
  }
  const storage = (await findOpencodeStorageRoot(root)) ?? join(root, "storage");
  if (await exists(storage)) {
    for (const item of await listJsonSessions(storage)) {
      if (seen.has(item.info.id)) continue;
      found.push({
        harness: "opencode",
        path: item.path,
        relatedPaths: await jsonSessionRelatedPaths(item.path, item.info.id),
      });
    }
  }
  return found;
}

async function discoverOpencodeDatabase(dbPath: string): Promise<DiscoveredSession[]> {
  const related = await sqliteRelatedPaths(dbPath);
  const sessions = await listSqliteRootSessions(dbPath);
  return sessions.map((session) => ({
    harness: "opencode" as const,
    path: sqliteSessionPath(dbPath, session.id),
    relatedPaths: related,
  }));
}

async function discoverOpencodeJsonFile(path: string): Promise<DiscoveredSession[]> {
  const storage = storageRootFromSessionPath(path);
  if (!storage) return [];
  const roots = await listJsonSessions(storage);
  const match = roots.find((item) => item.path === path);
  if (!match) {
    try {
      const info = JSON.parse(await readFile(path, "utf8")) as { id?: string; parentID?: string };
      const id = info.id;
      if (!id) return [];
      return [{ harness: "opencode", path, relatedPaths: await jsonSessionRelatedPaths(path, id) }];
    } catch {
      return [];
    }
  }
  return [
    {
      harness: "opencode",
      path: match.path,
      relatedPaths: await jsonSessionRelatedPaths(match.path, match.info.id),
    },
  ];
}

function inferHarness(path: string, allowed?: HarnessName[]): HarnessName | undefined {
  const normalized = path.replace(/\\/g, "/");
  const candidates: HarnessName[] = [];
  if (normalized.includes("/.claude/") || /\/claude-code\//.test(normalized)) candidates.push("claude-code");
  if (normalized.includes("/.codex/") || /rollout-.*\.jsonl/.test(normalized)) candidates.push("codex-cli");
  if (normalized.includes("/.pi/") || normalized.includes("/sessions/--")) {
    candidates.push("pi");
  }
  if (
    normalized.includes("/opencode/") ||
    normalized.includes("/.local/share/opencode/") ||
    /opencode(?:-[A-Za-z0-9._-]+)?\.db(?:#|$)/.test(normalized)
  ) {
    candidates.push("opencode");
  }
  const filtered = allowed ? candidates.filter((item) => allowed.includes(item)) : candidates;
  return filtered[0];
}

async function sniffHarnessDetailed(
  path: string,
): Promise<{ harness?: HarnessName; corrupt: boolean }> {
  try {
    const first = await readFirstNonEmptyLine(path);
    if (!first) return { corrupt: false };
    const record = JSON.parse(first) as Record<string, unknown>;
    if (record["type"] === "session_meta") return { harness: "codex-cli", corrupt: false };
    if (record["type"] === "session" && record["version"] !== undefined) return { harness: "pi", corrupt: false };
    if (record["sessionId"] !== undefined || record["parentUuid"] !== undefined) {
      return { harness: "claude-code", corrupt: false };
    }
    return { corrupt: false };
  } catch {
    return { corrupt: true };
  }
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await walk(path)));
    } else if (entry.isFile()) {
      out.push(path);
    }
  }
  return out;
}

async function exists(path: string): Promise<boolean> {
  return Boolean(await stat(path).catch(() => undefined));
}

function dedupe(items: DiscoveredSession[]): DiscoveredSession[] {
  const seen = new Set<string>();
  const out: DiscoveredSession[] = [];
  for (const item of items) {
    if (seen.has(item.path)) continue;
    seen.add(item.path);
    out.push(item);
  }
  return out;
}
