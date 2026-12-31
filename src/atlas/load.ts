import { readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDiscoveredSessionsDetailed } from "../adapters/load";
import { loadAtifSessions, looksLikeAtifJsonl, readAtifInput } from "../atif/load";
import { invalidDataError, missingStoreError, usageError } from "../cli/errors";
import type { NormalizedSession } from "../model/types";
import { readStore } from "../store/store";

export async function atlasFixturePaths(cwd = process.cwd()): Promise<{ paths: string[]; exclusions: string }> {
  const root = await findAtlasRoot(cwd);
  return {
    paths: [
      join(root, "test/fixtures/claude-code/sess-cc-1.jsonl"),
      join(root, "test/fixtures/codex-cli/rollout-2026-10-30T11-00-00-cx-1.jsonl"),
      join(root, "test/fixtures/pi/2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"),
      join(root, "benchmarks/atlas/fixture/excluded/secret-client.jsonl"),
    ],
    exclusions: join(root, "benchmarks/atlas/fixture/exclusions.txt"),
  };
}

export async function loadAtlasSessions(options: {
  input?: string;
  paths?: string[];
  fixture?: boolean;
  cwd?: string;
}): Promise<NormalizedSession[]> {
  if (options.fixture) {
    const fixture = await atlasFixturePaths(options.cwd);
    return loadNativePaths(fixture.paths);
  }
  if (options.paths && options.paths.length > 0) {
    return loadNativePaths(options.paths);
  }
  if (!options.input) {
    throw usageError("atlas requires --in, --path, or --fixture");
  }
  return loadInput(options.input);
}

async function loadNativePaths(paths: string[]): Promise<NormalizedSession[]> {
  const loaded = await loadDiscoveredSessionsDetailed({ paths, concurrency: 4 });
  if (loaded.sessions.length === 0) {
    throw invalidDataError(loaded.failures[0]?.message ?? "no sessions loaded from --path");
  }
  if (loaded.failures.length > 0) {
    throw invalidDataError(`failed to load ${loaded.failures.length} session(s)`, {
      failures: loaded.failures,
    });
  }
  return sortSessions(loaded.sessions);
}

async function loadInput(input: string): Promise<NormalizedSession[]> {
  if (input.endsWith(".atif.tar.zst") || input.endsWith(".tar.zst")) {
    return sortSessions(await loadAtifSessions(input));
  }
  const info = await stat(input).catch(() => undefined);
  if (!info) throw missingStoreError(input);
  if (info.isFile()) {
    const text = await readFile(input, "utf8");
    if (
      looksLikeAtifJsonl(text) ||
      input.endsWith(".jsonl") ||
      input.endsWith(".atif.jsonl") ||
      input.endsWith(".atif-e.jsonl")
    ) {
      await readAtifInput(input);
      return sortSessions(await loadAtifSessions(input));
    }
  }
  return sortSessions(await readStore(input));
}

async function findAtlasRoot(cwd: string): Promise<string> {
  const starts = [resolve(cwd), dirname(fileURLToPath(import.meta.url))];
  for (const start of starts) {
    let current = start;
    for (let i = 0; i < 8; i++) {
      const marker = join(current, "benchmarks/atlas/fixture/exclusions.txt");
      if (await exists(marker)) return current;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  throw usageError("atlas fixture corpus was not found; run from a TraceKit checkout");
}

async function exists(path: string): Promise<boolean> {
  return Boolean(await stat(path).catch(() => undefined));
}

function sortSessions(sessions: NormalizedSession[]): NormalizedSession[] {
  return [...sessions].sort((a, b) => a.sessionId.localeCompare(b.sessionId) || a.sourcePath.localeCompare(b.sourcePath));
}
