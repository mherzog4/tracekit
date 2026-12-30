#!/usr/bin/env node
import { Command, Options } from "@effect/cli"
import { NodeContext, NodeRuntime } from "@effect/platform-node"
import { Console, Effect, Option } from "effect"
import { validateAtifText } from "./atif/validator.ts"
import { buildFailureReport, exportDataset, ingestSessions } from "./services/pipeline.ts"
import { readTextFile } from "./util/jsonl.ts"

const VERSION = "0.1.0"

const harnessOpt = Options.optional(Options.text("harness")).pipe(
  Options.withDescription("Harness id: claude-code, codex, pi, or all"),
)
const pathOpt = Options.optional(Options.text("path")).pipe(
  Options.withDescription("Explicit session file or directory override"),
)
const homeOpt = Options.optional(Options.text("home")).pipe(Options.withDescription("Override HOME for discovery"))
const outOpt = Options.optional(Options.text("out")).pipe(Options.withDescription("Output path or store directory"))
const storeOpt = Options.optional(Options.text("store")).pipe(Options.withDescription("TraceKit store directory (default: .tracekit)"))
const formatReport = Options.choice("format", ["md", "json"]).pipe(
  Options.withDefault("json" as const),
  Options.withDescription("Report format"),
)
const formatExport = Options.choice("format", ["atif", "evals"]).pipe(Options.withDescription("Export format"))
const noRedact = Options.boolean("no-redact").pipe(
  Options.withDefault(false),
  Options.withDescription("Disable default secret/path redaction on export"),
)

function optionalString(value: Option.Option<string>): string | undefined {
  return Option.isSome(value) ? value.value : undefined
}

const ingest = Command.make(
  "ingest",
  { harness: harnessOpt, path: pathOpt, home: homeOpt, out: outOpt },
  ({ harness, path, home, out }) =>
    ingestSessions({
      harness: optionalString(harness),
      path: optionalString(path),
      home: optionalString(home),
      out: optionalString(out),
    }).pipe(
      Effect.flatMap((result) => Console.log(JSON.stringify(result, null, 2))),
    ),
)

const report = Command.make(
  "report",
  { format: formatReport, path: pathOpt, store: storeOpt },
  ({ format, path, store }) =>
    buildFailureReport({
      format,
      path: optionalString(path),
      store: optionalString(store),
    }).pipe(Effect.flatMap(({ text }) => Console.log(text.endsWith("\n") ? text.slice(0, -1) : text))),
)

const exportCmd = Command.make(
  "export",
  { format: formatExport, path: pathOpt, store: storeOpt, out: outOpt, noRedact },
  ({ format, path, store, out, noRedact }) =>
    exportDataset({
      format,
      path: optionalString(path),
      store: optionalString(store),
      out: optionalString(out),
      redact: !noRedact,
    }).pipe(
      Effect.flatMap((result) =>
        optionalString(out) ? Console.log(JSON.stringify({ ok: true, out: optionalString(out), redacted: result.redacted, format })) : Console.log(result.text.endsWith("\n") ? result.text.slice(0, -1) : result.text),
      ),
    ),
)

const validate = Command.make(
  "validate",
  { path: Options.text("path") },
  ({ path }) =>
    Effect.tryPromise({
      try: async () => {
        const text = await readTextFile(path)
        const result = validateAtifText(text)
        console.log(JSON.stringify({ ok: result.ok, document_type: result.document_type, issues: result.issues }, null, 2))
        if (!result.ok) {
          throw new Error(`ATIF validation failed with ${result.issues.length} issue(s)`)
        }
      },
      catch: (error) => (error instanceof Error ? error : new Error(String(error))),
    }),
)

const root = Command.make("tracekit").pipe(Command.withSubcommands([ingest, report, exportCmd, validate]))

const cli = Command.run(root, {
  name: "TraceKit",
  version: VERSION,
})

cli(process.argv).pipe(Effect.provide(NodeContext.layer), NodeRuntime.runMain)
