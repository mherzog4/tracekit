import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { HarnessName } from "../model/types";
import { decompressZstd } from "./zstd";

export interface DiscoveredSession {
  harness: HarnessName;
  path: string;
  relatedPaths: string[];
}

export interface DiscoverOptions {
  home?: string;
  harnesses?: HarnessName[];
  paths?: string[];
  claudeRoot?: string;
  codexRoot?: string;
  piRoot?: string;
}

export async function discoverSessions(options: DiscoverOptions = {}): Promise<DiscoveredSession[]> {
  if (options.paths && options.paths.length > 0) {
    const found: DiscoveredSession[] = [];
    for (const path of options.paths) {
      found.push(...(await discoverFromExplicitPath(path, options)));
    }
    return dedupe(found);
  }

  const home = options.home ?? homedir();
  const harnesses = options.harnesses ?? ["claude-code", "codex-cli", "pi"];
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
  return dedupe(found);
}

export async function readSessionText(path: string): Promise<string> {
  const buf = await readFile(path);
  if (path.endsWith(".zst")) {
    return decompressZstd(buf).toString("utf8");
  }
  if (path.endsWith(".gz")) {
    return gunzipSync(buf).toString("utf8");
  }
  return buf.toString("utf8");
}

export function isClaudeSubagentPath(path: string): boolean {
  return /(?:^|[\\/])subagents(?:[\\/]|$)/i.test(path);
}

async function discoverFromExplicitPath(
  path: string,
  options: DiscoverOptions,
): Promise<DiscoveredSession[]> {
  const info = await stat(path).catch(() => undefined);
  if (!info) return [];
  if (info.isFile()) {
    const harness = inferHarness(path, options.harnesses) ?? (await sniffHarness(path));
    if (!harness) return [];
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
  const files = await walk(path);
  const found: DiscoveredSession[] = [];
  for (const file of files) {
    if (!/\.jsonl(?:\.zst)?$/.test(file)) continue;
    if (isClaudeSubagentPath(file)) continue;
    const harness = inferHarness(file, options.harnesses) ?? (await sniffHarness(file));
    if (!harness) continue;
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

function inferHarness(path: string, allowed?: HarnessName[]): HarnessName | undefined {
  const normalized = path.replace(/\\/g, "/");
  const candidates: HarnessName[] = [];
  if (normalized.includes("/.claude/") || normalized.includes("claude")) candidates.push("claude-code");
  if (normalized.includes("/.codex/") || /rollout-.*\.jsonl/.test(normalized)) candidates.push("codex-cli");
  if (normalized.includes("/.pi/") || normalized.includes("/sessions/--") || /\/pi\//.test(normalized)) {
    candidates.push("pi");
  }
  const filtered = allowed ? candidates.filter((item) => allowed.includes(item)) : candidates;
  return filtered[0] ?? allowed?.[0];
}

async function sniffHarness(path: string): Promise<HarnessName | undefined> {
  try {
    const text = await readSessionText(path);
    const first = text.split(/\r?\n/).find((line) => line.trim().length > 0);
    if (!first) return undefined;
    const record = JSON.parse(first) as Record<string, unknown>;
    if (record["type"] === "session_meta") return "codex-cli";
    if (record["type"] === "session" && record["version"] !== undefined) return "pi";
    if (record["sessionId"] !== undefined || record["parentUuid"] !== undefined) return "claude-code";
  } catch {
    return undefined;
  }
  return undefined;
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
