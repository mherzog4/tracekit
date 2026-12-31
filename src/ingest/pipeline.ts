import { Chunk, Effect, Stream } from "effect";
import { discoverSessionsDetailed, type DiscoverOptions } from "../adapters/discover";
import { loadDiscoveredStream, type LoadFailure } from "../adapters/load";
import { sessionToAtifJsonl } from "../atif/document";
import { validateAtifJsonl } from "../atif/validator";
import { emptyDiscoveryError, invalidDataError } from "../cli/errors";
import { runDetectors } from "../detectors/index";
import type { NormalizedSession, NormalizedTrajectory } from "../model/types";
import { commitIndex, persistSession, readIndexedSession, type StoreIndex } from "../store/store";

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
  sessions?: Array<StoreIndex["sessions"][number] & { diagnostics?: NormalizedSession["diagnostics"] }>;
}

export interface IngestOptions extends DiscoverOptions {
  out: string;
  concurrency?: number;
  strict?: boolean;
  replace?: boolean;
  verbose?: boolean;
  onProgress?: (done: number, total: number, path: string) => void;
}

export async function runIngest(options: IngestOptions): Promise<IngestSummary> {
  const discovered = await discoverSessionsDetailed(options);
  if (discovered.sessions.length === 0 && discovered.skipped.length === 0) throw emptyDiscoveryError();

  const loaded = await loadDiscoveredStream(discovered.sessions, options.concurrency ?? 4);
  const skipped: IngestSkip[] = [
    ...discovered.skipped.map((item) => ({ path: item.path, code: item.code, message: item.message })),
    ...loaded.failures.map((failure) => toSkip(failure)),
  ];
  const persisted: StoreIndex["sessions"] = [];
  const diagnostics = new Map<string, NormalizedSession["diagnostics"]>();

  const persistStream = Stream.fromIterable(loaded.sessions).pipe(
    Stream.mapEffect(
      (session) =>
        Effect.promise(async () => {
          try {
            const merged = options.replace ? session : await mergeStoredTrajectories(options.out, session);
            const jsonl = sessionToAtifJsonl(merged, runDetectors(merged));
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
            return { ok: true as const, entry, session: merged };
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

  const persistedResults = Chunk.toReadonlyArray(await Effect.runPromise(Stream.runCollect(persistStream)));
  let done = 0;
  for (const result of persistedResults) {
    done += 1;
    if (result.ok) {
      persisted.push(result.entry);
      diagnostics.set(result.session.sessionId, result.session.diagnostics);
      options.onProgress?.(done, loaded.sessions.length, result.session.sourcePath);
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
  await commitIndex(options.out, persisted, { merge: !options.replace });
  const summary: IngestSummary = {
    ok: skipped.length === 0,
    command: "ingest",
    out: options.out,
    session_count: persisted.length,
    skipped_count: skipped.length,
    skipped,
    merge: !options.replace,
  };
  if (options.verbose) {
    summary.sessions = persisted.map((entry) => ({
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

async function mergeStoredTrajectories(outDir: string, incoming: NormalizedSession): Promise<NormalizedSession> {
  const existing = await readIndexedSession(outDir, incoming.sessionId).catch(() => undefined);
  if (!existing) return incoming;
  const byId = new Map<string, NormalizedTrajectory>();
  for (const trajectory of existing.trajectories) byId.set(trajectory.trajectoryId, trajectory);
  for (const trajectory of incoming.trajectories) byId.set(trajectory.trajectoryId, trajectory);
  const trajectories = [...byId.values()];
  for (const trajectory of trajectories) {
    const children = trajectories
      .filter((item) => item.parentTrajectoryId === trajectory.trajectoryId)
      .map((item) => item.trajectoryId);
    if (children.length > 0) trajectory.childTrajectoryIds = [...new Set([...(trajectory.childTrajectoryIds ?? []), ...children])];
  }
  return { ...incoming, trajectories };
}

function toSkip(failure: LoadFailure): IngestSkip {
  return {
    path: failure.path,
    harness: failure.harness,
    code: failure.code,
    message: failure.message,
  };
}
