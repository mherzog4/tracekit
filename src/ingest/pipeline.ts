import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { Chunk, Effect, Stream } from "effect";
import { joinCodexSessions } from "../adapters/codex-cli";
import { discoverSessionsDetailed, type DiscoverOptions, type DiscoveredSession } from "../adapters/discover";
import { sourceStillPresent } from "../adapters/opencode";
import { loadOne, type LoadFailure } from "../adapters/load";
import { linkPiParentSessions } from "../adapters/pi";
import { sessionToAtifJsonl } from "../atif/document";
import { validateAtifJsonl } from "../atif/validator";
import { emptyDiscoveryError, invalidDataError } from "../cli/errors";
import { DETECTOR_SET_VERSION, runDetectors } from "../detectors/index";
import type { Finding, HarnessName, NormalizedSession, NormalizedTrajectory } from "../model/types";
import {
  filesFingerprintMatch,
  fingerprintSource,
  fingerprintsMatch,
  parseStoredFiles,
  type SourceFingerprint,
} from "../store/fingerprint";
import {
  deleteIndexedSessions,
  ensureIndex,
  findDeletedSessions,
  listIndexedSources,
  readCachedSession,
  readCachedSessions,
  rebuildIndex,
  refreshDetectorFindings,
  replaceIndexSessions,
  upsertIndexedSession,
  type DeletedSession,
} from "../store/index-db";
import {
  commitIndex,
  persistSession,
  readIndexedSession,
  resolveStoreFile,
  withStoreLock,
  type StoreIndex,
} from "../store/store";

export interface IngestSkip {
  path: string;
  harness?: string;
  code: string;
  message: string;
}

export interface IngestSummary {
  ok: boolean;
  command: "ingest";
  out: string;
  session_count: number;
  skipped_count: number;
  skipped: IngestSkip[];
  merge: boolean;
  unchanged_count: number;
  updated_count: number;
  deleted: DeletedSession[];
  pruned_count: number;
  detector_version: string;
  sessions?: Array<StoreIndex["sessions"][number] & { diagnostics?: NormalizedSession["diagnostics"] }>;
}

export interface IngestOptions extends DiscoverOptions {
  out: string;
  concurrency?: number;
  strict?: boolean;
  replace?: boolean;
  verbose?: boolean;
  prune?: boolean;
  rebuildIndex?: boolean;
  onProgress?: (done: number, total: number, path: string) => void;
}

interface PreparedSource {
  discovered: DiscoveredSession;
  fingerprint?: SourceFingerprint;
  unchanged: boolean;
}

export async function runIngest(options: IngestOptions): Promise<IngestSummary> {
  const discovered = await discoverSessionsDetailed(options);
  const storeExists = await storePresent(options.out);
  if (discovered.sessions.length === 0 && discovered.skipped.length === 0 && (!storeExists || options.replace)) {
    throw emptyDiscoveryError();
  }

  if (storeExists) {
    await ensureIndex(options.out);
    if (options.rebuildIndex) await rebuildIndex(options.out);
    else await refreshDetectorFindings(options.out);
  }

  const storedSources = storeExists ? await listIndexedSources(options.out) : [];
  const storedByPath = new Map(storedSources.map((source) => [source.path, source]));
  const prepared = await prepareSources(discovered.sessions, storedByPath, Boolean(options.replace));
  const dirty = expandDirtySources(prepared, storedSources);
  const toLoad = prepared.filter((item) => dirty.has(item.discovered.path)).map((item) => item.discovered);

  const loaded = await loadSelected(toLoad, options.concurrency ?? 4);
  const skipped: IngestSkip[] = [
    ...discovered.skipped.map((item) => ({ path: item.path, code: item.code, message: item.message })),
    ...loaded.failures.map((failure) => toSkip(failure)),
  ];

  const unchangedSessions: NormalizedSession[] = [];
  if (!options.replace && storeExists) {
    const dirtySessionIds = new Set<string>();
    for (const item of prepared) {
      if (!dirty.has(item.discovered.path)) continue;
      const stored = storedByPath.get(item.discovered.path);
      if (stored) dirtySessionIds.add(stored.sessionId);
    }
    for (const session of loaded.sessions) dirtySessionIds.add(session.sessionId);
    const cached = await readCachedSessions(options.out);
    const storedSources = await listIndexedSources(options.out);
    for (const item of cached) {
      if (dirtySessionIds.has(item.session.sessionId)) continue;
      if (await sessionSourcesPresent(item.session, storedSources)) unchangedSessions.push(item.session);
    }
  }

  const combined = linkPiParentSessions(joinCodexSessions([...unchangedSessions, ...loaded.sessions]));
  const combinedById = new Map(combined.map((session) => [session.sessionId, session]));
  const loadedIds = new Set(loaded.sessions.map((session) => session.sessionId));
  const sessionsToPersist = options.replace
    ? combined
    : combined.filter((session) => loadedIds.has(session.sessionId) || sessionWasRelinked(session, unchangedSessions));

  const persisted: StoreIndex["sessions"] = [];
  const pendingIndex: Array<{
    session: NormalizedSession;
    findings: ReturnType<typeof runDetectors>;
    entry: StoreIndex["sessions"][number];
    sources: SourceFingerprint[];
  }> = [];
  const diagnostics = new Map<string, NormalizedSession["diagnostics"]>();
  const fingerprintsByPath = new Map(
    prepared.filter((item) => item.fingerprint).map((item) => [item.discovered.path, item.fingerprint!]),
  );

  const persistStream = Stream.fromIterable(sessionsToPersist).pipe(
    Stream.mapEffect(
      (session) =>
        Effect.promise(async () => {
          try {
            const merged = options.replace ? session : await mergeStoredTrajectories(options.out, session);
            const findings = runDetectors(merged);
            const jsonl = sessionToAtifJsonl(merged, findings);
            const validated = validateAtifJsonl(jsonl, { strict: true });
            if (!validated.ok) {
              return {
                ok: false as const,
                skip: {
                  path: session.sourcePath,
                  harness: session.harness,
                  code: "atif_invalid",
                  message: validated.issues[0]?.message ?? "ATIF validation failed",
                },
              };
            }
            const entry = await persistSession(options.out, merged, jsonl);
            const sources = sourcesForSession(merged, prepared, fingerprintsByPath);
            return { ok: true as const, entry, session: merged, findings, sources };
          } catch (error) {
            return {
              ok: false as const,
              skip: {
                path: session.sourcePath,
                harness: session.harness,
                code: "persist_failed",
                message: error instanceof Error ? error.message : String(error),
              },
            };
          }
        }),
      { concurrency: 1 },
    ),
  );

  const persistedResults =
    sessionsToPersist.length === 0
      ? []
      : Chunk.toReadonlyArray(await Effect.runPromise(Stream.runCollect(persistStream)));
  let done = 0;
  for (const result of persistedResults) {
    done += 1;
    if (result.ok) {
      persisted.push(result.entry);
      pendingIndex.push({
        session: result.session,
        findings: result.findings,
        entry: result.entry,
        sources: result.sources,
      });
      diagnostics.set(result.session.sessionId, result.session.diagnostics);
      options.onProgress?.(done, sessionsToPersist.length, result.session.sourcePath);
    } else {
      skipped.push(result.skip);
    }
  }

  if (options.strict && skipped.length > 0) {
    throw invalidDataError(
      `strict ingest failed: skipped ${skipped.length} session(s); first: ${skipped[0]?.message ?? "unknown"}`,
      { skipped },
    );
  }

  await withStoreLock(options.out, async () => {
    for (const item of pendingIndex) {
      await upsertIndexedSession(options.out, item.session, item.findings, item.entry.file, item.sources);
    }
  });

  const unchangedEntries: StoreIndex["sessions"] = [];
  if (!options.replace && storeExists) {
    const persistedIds = new Set(persisted.map((entry) => entry.session_id));
    const cached = await readCachedSessions(options.out);
    for (const item of cached) {
      if (persistedIds.has(item.session.sessionId)) continue;
      if (combinedById.has(item.session.sessionId) || unchangedSessions.some((session) => session.sessionId === item.session.sessionId)) {
        unchangedEntries.push({
          session_id: item.session.sessionId,
          harness: item.session.harness,
          source_path: item.session.sourcePath,
          file: item.storeFile,
        });
      }
    }
  }

  const indexEntries = [...persisted, ...unchangedEntries];
  if (options.replace && persisted.length === 0) {
    throw skipped.length > 0
      ? invalidDataError(
          `strict ingest failed: skipped ${skipped.length} session(s); first: ${skipped[0]?.message ?? "unknown"}`,
          { skipped },
        )
      : emptyDiscoveryError();
  }
  if (indexEntries.length > 0 || options.replace) {
    await commitIndex(options.out, indexEntries, { merge: !options.replace });
  } else if (!storeExists && discovered.sessions.length === 0) {
    throw emptyDiscoveryError();
  }

  if (options.replace) {
    await replaceIndexSessions(options.out, new Set(indexEntries.map((entry) => entry.session_id)));
  }

  const liveIds = new Set(combined.map((session) => session.sessionId));
  for (const entry of unchangedEntries) liveIds.add(entry.session_id);
  for (const entry of persisted) liveIds.add(entry.session_id);
  const deleted =
    storeExists || indexEntries.length > 0 ? await findDeletedSessions(options.out, liveIds) : [];
  let pruned = 0;
  if (options.prune && deleted.length > 0) {
    pruned = await pruneDeleted(options.out, deleted);
  }

  if (persisted.length === 0 && unchangedEntries.length === 0 && skipped.length === 0 && deleted.length === 0) {
    throw emptyDiscoveryError();
  }

  const summary: IngestSummary = {
    ok: skipped.length === 0,
    command: "ingest",
    out: options.out,
    session_count: persisted.length + unchangedEntries.length,
    skipped_count: skipped.length,
    skipped,
    merge: !options.replace,
    unchanged_count: unchangedEntries.length,
    updated_count: persisted.length,
    deleted,
    pruned_count: pruned,
    detector_version: DETECTOR_SET_VERSION,
  };
  if (options.verbose) {
    summary.sessions = [...persisted, ...unchangedEntries].map((entry) => ({
      ...entry,
      diagnostics: diagnostics.get(entry.session_id) ?? {
        tornFinalLine: false,
        skippedBlank: 0,
        skippedMalformed: 0,
        warnings: [],
      },
    }));
  }
  return summary;
}

export async function runRebuildIndex(dir: string): Promise<{ ok: true; command: "rebuild-index"; in: string; session_count: number }> {
  await rebuildIndex(dir);
  const sessions = await readCachedSessions(dir);
  return { ok: true, command: "rebuild-index", in: dir, session_count: sessions.length };
}

export interface IngestOneResult {
  session: NormalizedSession;
  findings: Finding[];
  updated: boolean;
  unchanged: boolean;
  sourcePath: string;
  fingerprint: string;
}

/** Parse, detect, and persist a single session without rewriting the rest of the store. */
export async function ingestOneSession(options: {
  path: string;
  out: string;
  harness?: HarnessName;
  signal?: AbortSignal;
}): Promise<IngestOneResult> {
  throwIfAborted(options.signal);
  const discovered = await discoverSessionsDetailed({
    paths: [options.path],
    harnesses: options.harness ? [options.harness] : undefined,
  });
  const item = discovered.sessions[0];
  if (!item) {
    const skip = discovered.skipped[0];
    throw new Error(skip?.message ?? `unrecognized session file: ${options.path}`);
  }

  const storeExists = await storePresent(options.out);
  if (storeExists) await ensureIndex(options.out);

  const fingerprint = await fingerprintSource(item.path, item.relatedPaths);
  if (!fingerprint) throw new Error(`unreadable session file: ${item.path}`);

  if (storeExists) {
    const stored = (await listIndexedSources(options.out)).find((source) => source.path === item.path);
    if (stored && fingerprintsMatch(fingerprint, stored)) {
      const cached = await readCachedSession(options.out, stored.sessionId).catch(() => undefined);
      if (cached) {
        return {
          session: cached.session,
          findings: cached.findings,
          updated: false,
          unchanged: true,
          sourcePath: item.path,
          fingerprint: fingerprint.hash,
        };
      }
    }
  }

  const loaded = await loadOne(item.harness, item.path, item.relatedPaths);
  throwIfAborted(options.signal);
  if (isCorruptEmptySession(loaded)) {
    throw new Error(`corrupt session file: ${item.path}`);
  }
  const merged = storeExists ? await mergeStoredTrajectories(options.out, loaded) : loaded;
  const findings = runDetectors(merged);
  const jsonl = sessionToAtifJsonl(merged, findings);
  const validated = validateAtifJsonl(jsonl, { strict: true });
  if (!validated.ok) {
    throw new Error(validated.issues[0]?.message ?? "ATIF validation failed");
  }
  throwIfAborted(options.signal);
  const entry = await persistSession(options.out, merged, jsonl);
  await withStoreLock(options.out, async () => {
    await upsertIndexedSession(options.out, merged, findings, entry.file, [fingerprint]);
    await commitIndex(options.out, [entry], { merge: true, locked: true });
  });
  return {
    session: merged,
    findings,
    updated: true,
    unchanged: false,
    sourcePath: item.path,
    fingerprint: fingerprint.hash,
  };
}

async function prepareSources(
  discovered: DiscoveredSession[],
  storedByPath: Map<string, { size: number; mtimeMs: number; hash: string; relatedJson: string }>,
  replace: boolean,
): Promise<PreparedSource[]> {
  const prepared: PreparedSource[] = [];
  for (const item of discovered) {
    const stored = storedByPath.get(item.path);
    const cheap = await fingerprintSource(item.path, item.relatedPaths, { hash: false });
    const storedFiles = stored ? parseStoredFiles(stored.relatedJson) : [];
    if (!replace && stored && cheap && storedFiles.length > 0 && filesFingerprintMatch(cheap.files, storedFiles)) {
      prepared.push({ discovered: item, fingerprint: { ...cheap, hash: stored.hash }, unchanged: true });
      continue;
    }
    const fingerprint = await fingerprintSource(item.path, item.relatedPaths);
    const unchanged = Boolean(!replace && stored && fingerprint && fingerprintsMatch(fingerprint, stored));
    prepared.push({ discovered: item, fingerprint, unchanged });
  }
  return prepared;
}

function expandDirtySources(
  prepared: PreparedSource[],
  storedSources: Array<{ path: string; sessionId: string; harness: string }>,
): Set<string> {
  const dirty = new Set(prepared.filter((item) => !item.unchanged).map((item) => item.discovered.path));
  const storedByPath = new Map(storedSources.map((source) => [source.path, source]));
  const discoveredByHarness = new Map<string, PreparedSource[]>();
  for (const item of prepared) {
    const list = discoveredByHarness.get(item.discovered.harness) ?? [];
    list.push(item);
    discoveredByHarness.set(item.discovered.harness, list);
  }

  const piGroup = discoveredByHarness.get("pi") ?? [];
  if (piGroup.some((item) => dirty.has(item.discovered.path))) {
    for (const item of piGroup) dirty.add(item.discovered.path);
  }

  const codexGroup = discoveredByHarness.get("codex-cli") ?? [];
  if (codexGroup.some((item) => dirty.has(item.discovered.path))) {
    const dirtySessionIds = new Set<string>();
    for (const item of codexGroup) {
      if (!dirty.has(item.discovered.path)) continue;
      const stored = storedByPath.get(item.discovered.path);
      if (stored) dirtySessionIds.add(stored.sessionId);
    }
    for (const item of codexGroup) {
      const stored = storedByPath.get(item.discovered.path);
      if (!stored || dirtySessionIds.has(stored.sessionId) || dirty.has(item.discovered.path)) {
        dirty.add(item.discovered.path);
      }
    }
    if (codexGroup.some((item) => !storedByPath.has(item.discovered.path))) {
      for (const item of codexGroup) dirty.add(item.discovered.path);
    }
  }
  return dirty;
}

async function loadSelected(
  discovered: DiscoveredSession[],
  concurrency: number,
): Promise<{ sessions: NormalizedSession[]; failures: LoadFailure[] }> {
  const sessions: NormalizedSession[] = [];
  const failures: LoadFailure[] = [];
  if (discovered.length === 0) return { sessions, failures };
  const stream = Stream.fromIterable(discovered).pipe(
    Stream.mapEffect(
      (item) =>
        Effect.promise(async () => {
          try {
            const session = await loadOne(item.harness, item.path, item.relatedPaths);
            if (isCorruptEmptySession(session)) {
              throw new Error(`corrupt session file: ${item.path}`);
            }
            return { ok: true as const, session };
          } catch (error) {
            return { ok: false as const, failure: classifyLoadFailure(item, error) };
          }
        }),
      { concurrency: Math.max(1, concurrency) },
    ),
  );
  const loaded = Chunk.toReadonlyArray(await Effect.runPromise(Stream.runCollect(stream)));
  for (const item of loaded) {
    if (item.ok) sessions.push(item.session);
    else failures.push(item.failure);
  }
  return { sessions, failures };
}

function sourcesForSession(
  session: NormalizedSession,
  prepared: PreparedSource[],
  fingerprintsByPath: Map<string, SourceFingerprint>,
): SourceFingerprint[] {
  const paths = new Set<string>([session.sourcePath, ...session.trajectories.map((trajectory) => trajectory.sourcePath)]);
  const sources: SourceFingerprint[] = [];
  for (const item of prepared) {
    if (paths.has(item.discovered.path) || item.discovered.relatedPaths.some((path) => paths.has(path))) {
      const fingerprint = fingerprintsByPath.get(item.discovered.path) ?? item.fingerprint;
      if (fingerprint) sources.push(fingerprint);
    }
  }
  if (sources.length === 0) {
    const fallback = fingerprintsByPath.get(session.sourcePath);
    if (fallback) sources.push(fallback);
  }
  return sources;
}

function sessionWasRelinked(session: NormalizedSession, unchanged: NormalizedSession[]): boolean {
  const previous = unchanged.find((item) => item.sessionId === session.sessionId);
  if (!previous) return false;
  return JSON.stringify(previous.trajectories.map((trajectory) => trajectory.childTrajectoryIds ?? [])) !==
    JSON.stringify(session.trajectories.map((trajectory) => trajectory.childTrajectoryIds ?? []));
}

async function mergeStoredTrajectories(outDir: string, incoming: NormalizedSession): Promise<NormalizedSession> {
  const cached = await readCachedSession(outDir, incoming.sessionId).catch(() => undefined);
  const existing = cached?.session ?? (await readIndexedSession(outDir, incoming.sessionId).catch(() => undefined));
  if (!existing) return incoming;
  const byId = new Map<string, NormalizedTrajectory>();
  for (const trajectory of existing.trajectories) byId.set(trajectory.trajectoryId, trajectory);
  for (const trajectory of incoming.trajectories) byId.set(trajectory.trajectoryId, trajectory);
  const trajectories = [...byId.values()];
  for (const trajectory of trajectories) {
    const children = trajectories
      .filter((item) => item.parentTrajectoryId === trajectory.trajectoryId)
      .map((item) => item.trajectoryId);
    if (children.length > 0) {
      trajectory.childTrajectoryIds = [...new Set([...(trajectory.childTrajectoryIds ?? []), ...children])];
    }
  }
  return { ...incoming, trajectories };
}

async function pruneDeleted(dir: string, deleted: DeletedSession[]): Promise<number> {
  const cached = await readCachedSessions(dir);
  return withStoreLock(dir, async () => {
    const ids = deleted.map((item) => item.session_id);
    await deleteIndexedSessions(dir, ids);
    const remaining = cached.filter((item) => !ids.includes(item.session.sessionId));
    await commitIndex(
      dir,
      remaining.map((item) => ({
        session_id: item.session.sessionId,
        harness: item.session.harness,
        source_path: item.session.sourcePath,
        file: item.storeFile,
      })),
      { merge: false, locked: true },
    );
    for (const item of cached) {
      if (!ids.includes(item.session.sessionId) || !item.storeFile) continue;
      await unlink(resolveStoreFile(dir, item.storeFile)).catch(() => undefined);
    }
    return ids.length;
  });
}

async function sessionSourcesPresent(
  session: NormalizedSession,
  sources: Array<{ path: string; sessionId: string }>,
): Promise<boolean> {
  const paths = sources.filter((source) => source.sessionId === session.sessionId).map((source) => source.path);
  const candidates = paths.length > 0 ? paths : [session.sourcePath];
  for (const path of candidates) {
    if (await sourceStillPresent(path)) return true;
  }
  return false;
}

async function storePresent(dir: string): Promise<boolean> {
  const { stat } = await import("node:fs/promises");
  return Boolean(await stat(join(dir, "index.json")).catch(() => undefined));
}

function isCorruptEmptySession(session: NormalizedSession): boolean {
  const steps = session.trajectories.reduce((sum, trajectory) => sum + trajectory.steps.length, 0);
  return steps === 0 && (session.diagnostics?.skippedMalformed ?? 0) > 0;
}

function classifyLoadFailure(item: DiscoveredSession, error: unknown): LoadFailure {
  const message = error instanceof Error ? error.message : String(error);
  const code = /ENOENT|EACCES|unreadable/i.test(message)
    ? "unreadable"
    : /JSON|corrupt|parse/i.test(message)
      ? "corrupt"
      : "parse_failed";
  return { path: item.path, harness: item.harness, code, message };
}

function toSkip(failure: LoadFailure): IngestSkip {
  return {
    path: failure.path,
    harness: failure.harness,
    code: failure.code,
    message: failure.message,
  };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error("hook timed out");
  error.name = "AbortError";
  throw error;
}
