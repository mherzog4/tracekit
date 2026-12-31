import { Command, Options } from "@effect/cli";
import { FileSystem } from "@effect/platform";
import { Console, Effect, Option } from "effect";
import { readFile, stat } from "node:fs/promises";
import { loadDiscoveredSessions } from "../adapters/load";
import { sessionToAtifJsonl, sessionsToAtifJsonl } from "../atif/document";
import { sessionsFromAtifJsonl } from "../atif/from-atif";
import { validateAtifJsonl } from "../atif/validator";
import { runDetectors } from "../detectors/index";
import { sessionsToEvalJsonl } from "../export/evals";
import type { HarnessName, NormalizedSession } from "../model/types";
import { redactJsonl, redactValue, scanJsonl, summarizeHits } from "../redact/redact";
import { buildReport, renderMarkdown } from "../report/report";
import { readStore, uniqueSessions, writeStore } from "../store/store";

const harnessOption = Options.choice("harness", ["claude-code", "codex-cli", "pi"] as const).pipe(
  Options.optional,
);
const pathOption = Options.text("path").pipe(Options.repeated);
const outOption = Options.text("out").pipe(Options.withDefault(".tracekit"));
const inOption = Options.text("in").pipe(Options.withDefault(".tracekit"));

export const ingestCommand = Command.make(
  "ingest",
  {
    harness: harnessOption,
    path: pathOption,
    out: outOption,
  },
  ({ harness, path, out }) =>
    Effect.gen(function* () {
      const discovered = yield* Effect.tryPromise({
        try: () =>
          loadDiscoveredSessions({
            harnesses: Option.isSome(harness) ? [harness.value as HarnessName] : undefined,
            paths: path.length > 0 ? [...path] : undefined,
          }),
        catch: (error) => new Error(`ingest failed: ${String(error)}`),
      });
      const sessions = uniqueSessions(discovered);
      const files = new Map<string, string>();
      for (const session of sessions) {
        const jsonl = sessionToAtifJsonl(session, runDetectors(session));
        const validated = validateAtifJsonl(jsonl, { strict: true });
        if (!validated.ok) {
          return yield* Effect.fail(
            new Error(
              `ATIF validation failed for ${session.sessionId}: ${validated.issues[0]?.message ?? "unknown"}`,
            ),
          );
        }
        files.set(session.sessionId, jsonl);
      }
      const index = yield* Effect.tryPromise({
        try: () => writeStore(out, sessions, files),
        catch: (error) => new Error(`failed to write store: ${String(error)}`),
      });
      yield* Console.log(
        JSON.stringify(
          {
            ok: true,
            command: "ingest",
            out,
            session_count: sessions.length,
            sessions: index.sessions.map((entry) => {
              const session = sessions.find((item) => item.sessionId === entry.session_id);
              return {
                ...entry,
                diagnostics: session?.diagnostics ?? {
                  tornFinalLine: false,
                  skippedBlank: 0,
                  skippedMalformed: 0,
                  warnings: [],
                },
              };
            }),
          },
          null,
          2,
        ),
      );
    }),
);

export const reportCommand = Command.make(
  "report",
  {
    in: inOption,
    format: Options.choice("format", ["md", "json"] as const).pipe(Options.withDefault("json" as const)),
    noRedact: Options.boolean("no-redact").pipe(Options.withDefault(false)),
  },
  ({ in: input, format, noRedact }) =>
    Effect.gen(function* () {
      const sessions = yield* loadSessions(input);
      const report = noRedact ? buildReport(sessions) : redactValue(buildReport(sessions));
      if (format === "md") {
        yield* Console.log(renderMarkdown(report));
      } else {
        yield* Console.log(JSON.stringify(report, null, 2));
      }
    }),
);

export const exportCommand = Command.make(
  "export",
  {
    in: inOption,
    format: Options.choice("format", ["atif", "evals"] as const).pipe(Options.optional),
    out: Options.text("out").pipe(Options.optional),
    noRedact: Options.boolean("no-redact").pipe(Options.withDefault(false)),
    checkRedaction: Options.boolean("check-redaction").pipe(Options.withDefault(false)),
  },
  ({ in: input, format, out, noRedact, checkRedaction }) =>
    Effect.gen(function* () {
      if (checkRedaction) {
        const result = yield* checkExistingExport(input);
        yield* Console.log(JSON.stringify(result, null, 2));
        if (!result.ok) {
          yield* Effect.sync(() => {
            process.exitCode = 1;
          });
        }
        return;
      }
      if (Option.isNone(format)) {
        return yield* Effect.fail(new Error("export requires --format atif|evals"));
      }
      const fs = yield* FileSystem.FileSystem;
      const sessions = yield* loadSessions(input);
      const shouldRedact = !noRedact;
      let body = "";
      if (format.value === "atif") {
        body = sessionsToAtifJsonl(
          sessions.map((session) => ({ session, findings: runDetectors(session) })),
        );
        const validated = validateAtifJsonl(body, { strict: true });
        if (!validated.ok) {
          return yield* Effect.fail(
            new Error(`ATIF export failed validation: ${validated.issues[0]?.message ?? "unknown"}`),
          );
        }
      } else {
        body = sessionsToEvalJsonl(sessions);
      }
      const redaction = shouldRedact ? redactJsonl(body) : { text: body, hits: [] };
      body = redaction.text;
      if (format.value === "atif") {
        const validated = validateAtifJsonl(body, { strict: true });
        if (!validated.ok) {
          return yield* Effect.fail(
            new Error(`redacted ATIF export failed validation: ${validated.issues[0]?.message ?? "unknown"}`),
          );
        }
      }
      if (Option.isSome(out)) {
        yield* fs.writeFileString(out.value, body);
        yield* Console.log(
          JSON.stringify({
            ok: true,
            command: "export",
            format: format.value,
            out: out.value,
            redacted: shouldRedact,
            session_count: sessions.length,
            redaction: summarizeHits(redaction.hits),
          }),
        );
      } else {
        yield* Console.log(body.endsWith("\n") ? body.slice(0, -1) : body);
      }
    }),
);

export const rootCommand = Command.make("tracekit").pipe(
  Command.withSubcommands([ingestCommand, reportCommand, exportCommand]),
);

function loadSessions(input: string) {
  return Effect.tryPromise({
    try: async () => {
      if (input.endsWith(".atif.jsonl") || input.endsWith(".jsonl")) {
        const text = await readFile(input, "utf8");
        return sessionsFromAtifJsonl(text, input);
      }
      return readStore(input);
    },
    catch: (error) => new Error(`failed to load sessions: ${String(error)}`),
  });
}

function checkExistingExport(input: string) {
  return Effect.tryPromise({
    try: async () => {
      const info = await stat(input).catch(() => undefined);
      if (!info) throw new Error(`export file not found: ${input}`);
      if (info.isDirectory()) {
        throw new Error("--check-redaction requires an ATIF export file, not a store directory");
      }
      const text = await readFile(input, "utf8");
      const findings = scanJsonl(text);
      return {
        ok: findings.length === 0,
        command: "export" as const,
        check_redaction: true,
        in: input,
        finding_count: findings.length,
        findings,
      };
    },
    catch: (error) => new Error(`redaction check failed: ${String(error)}`),
  });
}

export type { NormalizedSession };
