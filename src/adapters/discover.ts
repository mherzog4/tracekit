import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { missingPathError } from "../cli/errors";
import { readFirstNonEmptyLine, readSessionTextStreamed } from "../io/lines";
import type { HarnessName } from "../model/types";
import { looksLikeCursorExport } from "./cursor";
import { looksLikeDevinExport } from "./devin";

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
  cursorRoot?: string;
  devinRoot?: string;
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
  if (harnesses.includes("cursor")) {
    found.push(
      ...(await discoverCursor(options.cursorRoot ?? process.env["CURSOR_HOME"] ?? join(home, ".cursor"))),
    );
  }
  if (harnesses.includes("devin")) {
    found.push(...(await discoverDevin(devinCliRoot(home, options.devinRoot))));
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
    const sniffed = await sniffHarnessDetailed(path);
    const harness =
      selectedExportHarness(path, options.harnesses, await readSessionText(path).catch(() => "")) ??
      sniffed.harness ??
      inferHarness(path, options.harnesses) ??
      forcedHarness(path, options.harnesses);
    if (!harness) {
      skipped.push({
        path,
        code: sniffed.corrupt ? "corrupt" : "unrecognized",
        message: sniffed.corrupt ? `corrupt session file: ${path}` : `unrecognized session file: ${path}`,
      });
      return [];
    }
    if (options.harnesses && !options.harnesses.includes(harness)) return [];
    return [{ harness, path, relatedPaths: await relatedPathsFor(harness, path) }];
  }
  if (await isCursorRoot(path)) {
    return !options.harnesses || options.harnesses.includes("cursor") ? discoverCursor(path) : [];
  }
  if (await isDevinRoot(path)) {
    return !options.harnesses || options.harnesses.includes("devin") ? discoverDevin(path) : [];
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
    if (!isSessionCandidate(file)) continue;
    if (isClaudeSubagentPath(file) || isCursorSubagentPath(file)) continue;
    const sniffed = await sniffHarnessDetailed(file);
    const harness = sniffed.harness ?? inferHarness(file, options.harnesses);
    if (!harness) {
      if (isOptionalExportFile(file)) continue;
      skipped.push({
        path: file,
        code: sniffed.corrupt ? "corrupt" : "unrecognized",
        message: sniffed.corrupt ? `corrupt session file: ${file}` : `unrecognized session file: ${file}`,
      });
      continue;
    }
    if (options.harnesses && !options.harnesses.includes(harness)) continue;
    found.push({ harness, path: file, relatedPaths: await relatedPathsFor(harness, file) });
  }
  return found;
}

async function isClaudeRoot(path: string): Promise<boolean> {
  if (path.endsWith(".claude")) return true;
  if (await isCursorRoot(path)) return false;
  return exists(join(path, "projects"));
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

async function isCursorRoot(path: string): Promise<boolean> {
  const normalized = path.replace(/\\/g, "/");
  if (
    normalized.endsWith("/.cursor") ||
    normalized.endsWith(".cursor") ||
    normalized === "agent-transcripts" ||
    normalized.endsWith("/agent-transcripts")
  ) {
    return true;
  }
  const projects = join(path, "projects");
  if (!(await exists(projects))) return false;
  const files = await walk(projects);
  return files.some((file) => /(?:^|[\\/])agent-transcripts[\\/]/.test(file.replace(/\\/g, "/")));
}

async function isDevinRoot(path: string): Promise<boolean> {
  const normalized = path.replace(/\\/g, "/");
  if (normalized.endsWith("/devin/cli") || normalized.endsWith("/transcripts")) return true;
  const transcripts = join(path, "transcripts");
  if (!(await exists(transcripts))) return false;
  const files = await readdir(transcripts).catch(() => []);
  return files.some((name) => name.endsWith(".json"));
}

async function discoverCursor(root: string): Promise<DiscoveredSession[]> {
  const projects = (await exists(join(root, "projects"))) ? join(root, "projects") : root;
  if (!(await exists(projects))) return [];
  const files = await walk(projects);
  const found: DiscoveredSession[] = [];
  for (const file of files) {
    if (!/\.(jsonl|txt)$/i.test(file)) continue;
    if (!/(?:^|[\\/])agent-transcripts[\\/]/.test(file.replace(/\\/g, "/"))) continue;
    if (isCursorSubagentPath(file)) continue;
    found.push({ harness: "cursor", path: file, relatedPaths: await cursorRelated(file) });
  }
  return found;
}

async function discoverDevin(root: string): Promise<DiscoveredSession[]> {
  const transcripts = (await exists(join(root, "transcripts"))) ? join(root, "transcripts") : root;
  if (!(await exists(transcripts))) return [];
  const files = await walk(transcripts);
  return files
    .filter((file) => file.endsWith(".json"))
    .map((file) => ({ harness: "devin" as const, path: file, relatedPaths: [] }));
}

async function cursorRelated(sessionPath: string): Promise<string[]> {
  const dir = sessionPath.replace(/\.(jsonl|txt)$/i, "");
  const nested = join(dir, "subagents");
  const sibling = join(sessionPath.split(/[\\/]/).slice(0, -1).join("/") || ".", "subagents");
  const roots = [nested, sibling];
  const related: string[] = [];
  for (const subagents of roots) {
    if (!(await exists(subagents))) continue;
    const files = await walk(subagents);
    related.push(...files.filter((file) => /\.(jsonl|txt)$/i.test(file)));
  }
  return [...new Set(related)];
}

async function relatedPathsFor(harness: HarnessName, path: string): Promise<string[]> {
  if (harness === "claude-code") return claudeRelated(path);
  if (harness === "cursor") return cursorRelated(path);
  return [];
}

export function isCursorSubagentPath(path: string): boolean {
  return /(?:^|[\\/])agent-transcripts(?:[\\/].*)?[\\/]subagents(?:[\\/]|$)/i.test(path) ||
    (/(?:^|[\\/])subagents(?:[\\/]|$)/i.test(path) && /(?:^|[\\/])cursor(?:[\\/]|$)/i.test(path));
}

function isSessionCandidate(path: string): boolean {
  return /\.(jsonl(?:\.zst)?|json|md|txt)$/i.test(path);
}

function isOptionalExportFile(path: string): boolean {
  return /\.(json|md|txt)$/i.test(path);
}

function selectedExportHarness(path: string, allowed: HarnessName[] | undefined, text: string): HarnessName | undefined {
  if (!allowed || allowed.length !== 1) return undefined;
  const harness = allowed[0];
  if (harness === "cursor" && looksLikeCursorExport(text, path)) return "cursor";
  if (harness === "devin" && looksLikeDevinExport(text, path)) return "devin";
  return undefined;
}

function forcedHarness(path: string, allowed?: HarnessName[]): HarnessName | undefined {
  if (!allowed || allowed.length !== 1) return undefined;
  const harness = allowed[0];
  if (harness !== "cursor" && harness !== "devin") return undefined;
  if (harness === "cursor" && /\.(jsonl|json|md|txt)$/i.test(path)) return "cursor";
  if (harness === "devin" && /\.(jsonl|json)$/i.test(path)) return "devin";
  return undefined;
}

function devinCliRoot(home: string, override?: string): string {
  if (override) return override;
  if (process.env["DEVIN_HOME"]) return process.env["DEVIN_HOME"]!;
  const xdg = process.env["XDG_DATA_HOME"];
  if (xdg) return join(xdg, "devin", "cli");
  return join(home, ".local", "share", "devin", "cli");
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
    normalized.includes("/.cursor/") ||
    normalized.includes("/cursor/") ||
    normalized.includes("/agent-transcripts/")
  ) {
    candidates.push("cursor");
  }
  if (normalized.includes("/devin/") || /\/transcripts\/[^/]+\.json$/.test(normalized)) {
    candidates.push("devin");
  }
  const filtered = allowed ? candidates.filter((item) => allowed.includes(item)) : candidates;
  return filtered[0];
}

async function sniffHarnessDetailed(
  path: string,
): Promise<{ harness?: HarnessName; corrupt: boolean }> {
  try {
    if (/\.(json|md|txt)$/i.test(path) || path.toLowerCase().endsWith(".jsonl")) {
      const text = await readSessionText(path);
      if (!text.trim()) return { corrupt: false };
      const cursorHit = looksLikeCursorExport(text, path);
      const devinHit = looksLikeDevinExport(text, path);
      if (cursorHit && !devinHit) return { harness: "cursor", corrupt: false };
      if (devinHit && !cursorHit) return { harness: "devin", corrupt: false };
      if (cursorHit && devinHit) {
        const normalized = path.replace(/\\/g, "/").toLowerCase();
        if (normalized.includes("/devin/")) return { harness: "devin", corrupt: false };
        return { harness: "cursor", corrupt: false };
      }
    }
    const first = await readFirstNonEmptyLine(path);
    if (!first) return { corrupt: false };
    const record = JSON.parse(first) as Record<string, unknown>;
    if (record["type"] === "session_meta") return { harness: "codex-cli", corrupt: false };
    if (record["type"] === "session" && record["version"] !== undefined) return { harness: "pi", corrupt: false };
    if (record["sessionId"] !== undefined || record["parentUuid"] !== undefined) {
      return { harness: "claude-code", corrupt: false };
    }
    if (record["type"] === "turn_ended" || ((record["role"] === "user" || record["role"] === "assistant") && record["message"])) {
      return { harness: "cursor", corrupt: false };
    }
    return { corrupt: false };
  } catch {
    if (/\.(md|txt)$/i.test(path)) {
      const text = await readSessionText(path).catch(() => "");
      if (looksLikeCursorExport(text, path)) return { harness: "cursor", corrupt: false };
      return { corrupt: false };
    }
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
