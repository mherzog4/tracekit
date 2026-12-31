import { Args, Command, Options } from "@effect/cli";
import { Console, Effect, Option } from "effect";
import { readFile, stat } from "node:fs/promises";
import { collectReferencedBlobs, writeAtifTarZst } from "../atif/archive";
import { sessionsToAtifJsonl } from "../atif/document";
import { readAtifInput, validateAtifInput } from "../atif/load";
import { applyAtifPreviews } from "../atif/preview";
import { validateAtifJsonl } from "../atif/validator";
import { atlasFixturePaths, loadAtlasSessions } from "../atlas/load";
import { parseConsent, runAtlas } from "../atlas/pipeline";
import { verifyAtlasOutput } from "../atlas/redaction";
import type { AtlasCorpusKind } from "../atlas/types";
import { sessionsToDpoJsonl } from "../export/dpo";
import { sessionsToEvalCases, sessionsToEvalJsonl } from "../export/evals";
import { writeHarborTasks } from "../export/harbor";
import { validateDpoJsonl, validateEvalJsonl, validateSftJsonl } from "../export/schema";
import { sessionsToSftJsonl } from "../export/sft";
import type { EvalCase } from "../export/types";
import { HARNESS_NAMES } from "../adapters/registry";
import { hookCommand } from "./hook-commands";
import { runIngest, runRebuildIndex } from "../ingest/pipeline";
import { writeFileAtomic } from "../io/atomic";
import {
  DETECTOR_IDS,
  type DetectorId,
  type HarnessName,
  type NormalizedSession,
  type Severity,
} from "../model/types";
import { redactJsonl, redactValue, scanJsonl, summarizeHits } from "../redact/redact";
import { InvalidClusterNameCacheError } from "../llm/cache";
import {
  defaultClusterNameCachePath,
  defaultNameClustersOptions,
  nameReportClusters,
} from "../llm/name-clusters";
import {
  assertSafeEndpoint,
  createHttpLlmProvider,
  defaultEndpoint,
  defaultModel,
  resolveApiKey,
} from "../llm/providers";
import { LLM_PROVIDERS, type LlmProviderId } from "../llm/types";
import { filterSessions, type SessionFilter } from "../report/filter";
import { DEFAULT_PRICE_TABLE, parsePriceTable, type PriceTable } from "../report/prices";
import { buildReport, renderMarkdown, renderNdjson, renderTable } from "../report/report";
import { searchIndex } from "../store/index-db";
import { loadTracekitInput } from "./input";
import {
  EXIT,
  emptyDiscoveryError,
  formatError,
  invalidDataError,
  isTracekitError,
  missingStoreError,
  toTracekitError,
  TracekitError,
  usageError,
} from "./errors";

const harnessChoice = HARNESS_NAMES;
const severityChoice = ["low", "medium", "high", "critical"] as const;
const detectorChoice = DETECTOR_IDS;

const harnessOption = Options.choice("harness", harnessChoice).pipe(Options.optional);
const pathOption = Options.text("path").pipe(Options.repeated);
const outOption = Options.text("out").pipe(Options.withDefault(".tracekit"));
const inOption = Options.text("in").pipe(Options.withDefault(".tracekit"));
const jsonOption = Options.boolean("json").pipe(Options.withDefault(false));
const quietOption = Options.boolean("quiet").pipe(Options.withDefault(false));
const progressOption = Options.boolean("progress").pipe(Options.withDefault(false));

const detectorOption = Options.choice("detector", detectorChoice).pipe(Options.repeated);
const severityOption = Options.choice("severity", severityChoice).pipe(Options.repeated);
const modelOption = Options.text("model").pipe(Options.repeated);
const sinceOption = Options.text("since").pipe(Options.optional);
const untilOption = Options.text("until").pipe(Options.optional);
const priceTableOption = Options.text("price-table").pipe(Options.optional);

export const ingestCommand = Command.make(
  "ingest",
  {
    harness: harnessOption,
    path: pathOption,
    out: outOption,
    concurrency: Options.integer("concurrency").pipe(Options.withDefault(4)),
    strict: Options.boolean("strict").pipe(Options.withDefault(false)),
    replace: Options.boolean("replace").pipe(Options.withDefault(false)),
    verbose: Options.boolean("verbose").pipe(Options.withDefault(false)),
    prune: Options.boolean("prune").pipe(Options.withDefault(false)),
    json: jsonOption,
    quiet: quietOption,
    progress: progressOption,
  },
  (opts) =>
    runCli(opts.json, async () => {
      if (opts.concurrency < 1) throw usageError("--concurrency must be >= 1");
      const summary = await runIngest({
        harnesses: Option.isSome(opts.harness) ? [opts.harness.value as HarnessName] : undefined,
        paths: opts.path.length > 0 ? [...opts.path] : undefined,
        out: opts.out,
        concurrency: opts.concurrency,
        strict: opts.strict,
        replace: opts.replace,
        verbose: opts.verbose,
        prune: opts.prune,
        onProgress:
          opts.quiet || !opts.progress
            ? undefined
            : (done, total, path) => {
                process.stderr.write(`ingest ${done}/${total} ${path}\n`);
              },
      });
      if (summary.session_count === 0 && summary.skipped_count === 0 && summary.deleted.length === 0) {
        throw emptyDiscoveryError();
      }
      await ConsoleLog(JSON.stringify(summary, null, 2));
      if (summary.skipped_count > 0) {
        process.exitCode = opts.strict ? EXIT.invalidData : EXIT.partial;
        if (opts.strict) {
          throw invalidDataError(
            `strict ingest skipped ${summary.skipped_count} session(s)`,
            { skipped: summary.skipped },
          );
        }
      }
    }),
);

export const reportCommand = Command.make(
  "report",
  {
    in: inOption,
    format: Options.choice("format", ["md", "json", "table", "ndjson"] as const).pipe(
      Options.withDefault("json" as const),
    ),
    noRedact: Options.boolean("no-redact").pipe(Options.withDefault(false)),
    harness: harnessOption,
    detector: detectorOption,
    severity: severityOption,
    model: modelOption,
    since: sinceOption,
    until: untilOption,
    priceTable: priceTableOption,
    nameClusters: Options.boolean("name-clusters").pipe(Options.withDefault(false)),
    llmProvider: Options.choice("llm-provider", LLM_PROVIDERS).pipe(Options.optional),
    llmModel: Options.text("llm-model").pipe(Options.optional),
    llmEndpoint: Options.text("llm-endpoint").pipe(Options.optional),
    maxLlmTokens: Options.integer("max-llm-tokens").pipe(Options.optional),
    maxLlmCost: Options.float("max-llm-cost").pipe(Options.optional),
    llmTimeoutMs: Options.integer("llm-timeout-ms").pipe(Options.optional),
    llmCache: Options.text("llm-cache").pipe(Options.optional),
    json: jsonOption,
    quiet: quietOption,
  },
  (opts) =>
    runCli(opts.json || opts.format === "json" || opts.format === "ndjson", async () => {
      const table = await loadPriceTable(opts.priceTable);
      const loaded = await loadTracekitInput(opts.in);
      const filtered = filterSessions(loaded.sessions, loaded.findingsFor, toFilter(opts));
      const findings = filtered.sessions.flatMap((session) => loaded.findingsFor(session));
      let report = buildReport(filtered.sessions, undefined, table, findings);
      if (opts.nameClusters) {
        try {
          report = await nameReportClusters(report, await resolveNameClustersOptions(opts));
        } catch (error) {
          if (error instanceof InvalidClusterNameCacheError) throw usageError(error.message);
          throw error;
        }
      } else if (hasLlmOnlyFlags(opts)) {
        throw usageError("--llm-provider, --llm-model, --llm-endpoint, --max-llm-tokens, --max-llm-cost, --llm-timeout-ms, and --llm-cache require --name-clusters");
      }
      const visible = opts.noRedact ? report : redactValue(report);
      if (opts.format === "md") await ConsoleLog(renderMarkdown(visible));
      else if (opts.format === "table") await ConsoleLog(renderTable(visible));
      else if (opts.format === "ndjson") await ConsoleLog(renderNdjson(visible).trimEnd());
      else await ConsoleLog(JSON.stringify(visible, null, 2));
    }),
);

export const exportCommand = Command.make(
  "export",
  {
    in: inOption,
    format: Options.choice("format", ["atif", "evals", "sft", "dpo"] as const).pipe(Options.optional),
    out: Options.text("out").pipe(Options.optional),
    harborOut: Options.text("harbor-out").pipe(Options.optional),
    minQuality: Options.float("min-quality").pipe(Options.optional),
    noRedact: Options.boolean("no-redact").pipe(Options.withDefault(false)),
    checkRedaction: Options.boolean("check-redaction").pipe(Options.withDefault(false)),
    onlyFailures: Options.boolean("only-failures").pipe(Options.withDefault(false)),
    harness: harnessOption,
    detector: detectorOption,
    severity: severityOption,
    model: modelOption,
    since: sinceOption,
    until: untilOption,
    json: jsonOption,
    quiet: quietOption,
  },
  (opts) =>
    runCli(opts.json, async () => {
      if (opts.checkRedaction) {
        const result = await checkExistingExport(opts.in);
        await ConsoleLog(JSON.stringify(result, null, 2));
        if (!result.ok) process.exitCode = EXIT.invalidData;
        return;
      }
      if (Option.isNone(opts.format)) {
        throw usageError("export requires --format atif|evals|sft|dpo");
      }
      if (Option.isSome(opts.harborOut) && opts.format.value !== "evals") {
        throw usageError("--harbor-out requires --format evals");
      }
      if (Option.isSome(opts.minQuality) && opts.format.value !== "dpo") {
        throw usageError("--min-quality requires --format dpo");
      }
      const minQuality = Option.isSome(opts.minQuality) ? opts.minQuality.value : 0;
      if (minQuality < 0 || minQuality > 1) {
        throw usageError("--min-quality must be between 0 and 1");
      }
      const loaded = await loadTracekitInput(opts.in);
      const filtered = filterSessions(loaded.sessions, loaded.findingsFor, {
        ...toFilter(opts),
        onlyFailures: opts.onlyFailures,
      });
      const sessions = filtered.sessions;
      const shouldRedact = !opts.noRedact;
      const archiveOut = Option.isSome(opts.out) && opts.out.value.endsWith(".atif.tar.zst");
      let body = "";
      let evalCases: EvalCase[] = [];
      if (opts.format.value === "atif") {
        body = sessionsToAtifJsonl(
          sessions.map((session) => ({ session, findings: loaded.findingsFor(session) })),
        );
        const validated = validateAtifJsonl(body, { strict: true });
        if (!validated.ok) {
          throw invalidDataError(`ATIF export failed validation: ${validated.issues[0]?.message ?? "unknown"}`);
        }
      } else if (opts.format.value === "evals") {
        evalCases = sessionsToEvalCases(sessions, loaded.findingsFor);
        body = sessionsToEvalJsonl(sessions, loaded.findingsFor);
        assertExportSchema("evals", body);
      } else if (opts.format.value === "sft") {
        body = sessionsToSftJsonl(sessions, loaded.findingsFor);
        assertExportSchema("sft", body);
      } else {
        body = sessionsToDpoJsonl(sessions, minQuality, loaded.findingsFor);
        assertExportSchema("dpo", body);
      }
      const redaction = shouldRedact ? redactJsonl(body) : { text: body, hits: [] };
      body = redaction.text;
      if (opts.format.value === "evals") {
        assertExportSchema("evals", body);
        evalCases = parseEvalCases(body);
      } else if (opts.format.value === "sft") {
        assertExportSchema("sft", body);
      } else if (opts.format.value === "dpo") {
        assertExportSchema("dpo", body);
      }
      let blobs: ReturnType<typeof applyAtifPreviews>["blobs"] = [];
      if (opts.format.value === "atif") {
        const preview = applyAtifPreviews(body, { archiveBlobs: archiveOut });
        body = preview.jsonl;
        blobs = preview.blobs;
        if (archiveOut && loaded.blobs.size > 0) {
          const carried = collectReferencedBlobs(body, loaded.blobs);
          const seen = new Set(blobs.map((blob) => blob.hex));
          for (const blob of carried) {
            if (!seen.has(blob.hex)) blobs.push(blob);
          }
        }
        const validated = validateAtifJsonl(body, { strict: true });
        if (!validated.ok) {
          throw invalidDataError(
            `redacted ATIF export failed validation: ${validated.issues[0]?.message ?? "unknown"}`,
          );
        }
      }
      let harborTasks: string[] = [];
      if (Option.isSome(opts.harborOut)) {
        harborTasks = await writeHarborTasks(opts.harborOut.value, evalCases, { redact: shouldRedact });
      }
      if (Option.isSome(opts.out) || Option.isSome(opts.harborOut)) {
        if (Option.isSome(opts.out)) {
          if (archiveOut) {
            const archive = writeAtifTarZst(body, blobs);
            await writeFileAtomic(opts.out.value, archive, 0o600);
          } else {
            await writePrivateExport(opts.out.value, body);
          }
        }
        await ConsoleLog(
          JSON.stringify({
            ok: true,
            command: "export",
            format: opts.format.value,
            out: Option.isSome(opts.out) ? opts.out.value : undefined,
            harbor_out: Option.isSome(opts.harborOut) ? opts.harborOut.value : undefined,
            harbor_task_count: harborTasks.length,
            redacted: shouldRedact,
            session_count: sessions.length,
            record_count: body.trim() ? body.trim().split("\n").length : 0,
            archive: archiveOut,
            redaction: summarizeHits(redaction.hits),
          }),
        );
      } else {
        await ConsoleLog(body.endsWith("\n") ? body.slice(0, -1) : body);
      }
    }),
);

export const validateCommand = Command.make(
  "validate",
  {
    file: Args.text({ name: "file" }),
    json: Options.boolean("json").pipe(Options.withDefault(false)),
    maxDecompressedBytes: Options.integer("max-decompressed-bytes").pipe(Options.optional),
  },
  ({ file, json, maxDecompressedBytes }) =>
    runCli(json, async () => {
      const loaded = await readAtifInput(file, {
        maxDecompressedBytes: Option.isSome(maxDecompressedBytes) ? maxDecompressedBytes.value : undefined,
      });
      const result = validateAtifInput(loaded.jsonl);
      if (json) {
        await ConsoleLog(
          JSON.stringify(
            {
              ok: result.ok,
              file,
              document_type: loaded.documentType ?? result.documentType,
              issues: result.issues,
            },
            null,
            2,
          ),
        );
      } else if (result.ok) {
        await ConsoleLog(`ok ${file} (${loaded.documentType ?? result.documentType ?? "unknown"})`);
      } else {
        for (const issue of result.issues) {
          await ConsoleLog(`${file}:${issue.line}: ${issue.code}: ${issue.message}`);
        }
      }
      if (!result.ok) {
        throw invalidDataError(`ATIF validation failed for ${file}`);
      }
    }),
);

export const searchCommand = Command.make(
  "search",
  {
    query: Args.text({ name: "query" }),
    in: inOption,
    kind: Options.choice("kind", ["message", "command", "path", "evidence"] as const).pipe(Options.optional),
    limit: Options.integer("limit").pipe(Options.withDefault(50)),
    noRedact: Options.boolean("no-redact").pipe(Options.withDefault(false)),
    json: jsonOption,
  },
  (opts) =>
    runCli(true, async () => {
      if (opts.query.trim() === "") throw usageError("search requires a query");
      if (opts.limit < 1) throw usageError("--limit must be >= 1");
      const hits = await searchIndex(opts.in, opts.query, {
        limit: opts.limit,
        kind: Option.isSome(opts.kind) ? opts.kind.value : undefined,
      });
      const payload = {
        ok: true,
        command: "search" as const,
        query: opts.query,
        in: opts.in,
        redacted: !opts.noRedact,
        hit_count: hits.length,
        hits,
      };
      const visible = opts.noRedact ? payload : redactValue(payload);
      await ConsoleLog(JSON.stringify(visible, null, 2));
    }),
);

export const rebuildIndexCommand = Command.make(
  "rebuild-index",
  {
    in: inOption,
    json: jsonOption,
  },
  (opts) =>
    runCli(opts.json, async () => {
      const result = await runRebuildIndex(opts.in);
      await ConsoleLog(JSON.stringify(result, null, 2));
    }),
);

export const atlasCommand = Command.make(
  "atlas",
  {
    in: Options.text("in").pipe(Options.optional),
    path: pathOption,
    out: Options.text("out").pipe(Options.withDefault("atlas-out")),
    fixture: Options.boolean("fixture").pipe(Options.withDefault(false)),
    corpus: Options.choice("corpus", ["fixture", "local-sessions", "comparable-tasks"] as const).pipe(
      Options.optional,
    ),
    consent: Options.text("consent").pipe(Options.optional),
    exclude: Options.text("exclude").pipe(Options.repeated),
    excludeFile: Options.text("exclude-file").pipe(Options.optional),
    acceptExclusions: Options.boolean("accept-exclusions").pipe(Options.withDefault(false)),
    reviewExclusions: Options.boolean("review-exclusions").pipe(Options.withDefault(false)),
    checkRedaction: Options.boolean("check-redaction").pipe(Options.withDefault(false)),
    publish: Options.boolean("publish").pipe(Options.withDefault(false)),
    priceTable: priceTableOption,
    json: jsonOption,
    quiet: quietOption,
  },
  (opts) =>
    runCli(opts.json, async () => {
      if (opts.checkRedaction) {
        if (Option.isNone(opts.in)) throw usageError("atlas --check-redaction requires --in <atlas-out-dir>");
        const result = await verifyAtlasOutput(opts.in.value);
        await ConsoleLog(JSON.stringify({ command: "atlas", check_redaction: true, in: opts.in.value, ...result }, null, 2));
        if (!result.ok) process.exitCode = EXIT.invalidData;
        return;
      }
      if (opts.publish) {
        throw usageError(
          "publishing a Hugging Face dataset requires a separate explicit opt-in after local generation and manual redaction review; this command only writes a local dataset",
        );
      }
      if (Option.isNone(opts.consent)) {
        throw usageError("atlas requires --consent personal|permitted");
      }
      const consent = parseConsent(opts.consent.value);
      const corpusKind: AtlasCorpusKind = Option.isSome(opts.corpus)
        ? opts.corpus.value
        : opts.fixture
          ? "fixture"
          : "local-sessions";
      const fixture = opts.fixture ? await atlasFixturePaths() : undefined;
      const sessions = await loadAtlasSessions({
        fixture: opts.fixture,
        paths: opts.path.length > 0 ? [...opts.path] : undefined,
        input: Option.isSome(opts.in) ? opts.in.value : undefined,
      });
      const table = await loadPriceTable(opts.priceTable);
      const result = await runAtlas({
        sessions,
        outDir: opts.out,
        consent,
        corpusKind,
        exclusions: [...opts.exclude],
        exclusionFile: Option.isSome(opts.excludeFile)
          ? opts.excludeFile.value
          : fixture?.exclusions,
        acceptExclusions: opts.acceptExclusions,
        reviewOnly: opts.reviewExclusions || !opts.acceptExclusions,
        priceTable: table,
        publish: opts.publish,
      });
      await ConsoleLog(JSON.stringify(result, null, 2));
    }),
);

export const uiCommand = Command.make(
  "ui",
  {
    in: inOption,
    port: Options.integer("port").pipe(Options.withDefault(8787)),
    host: Options.text("host").pipe(Options.withDefault("127.0.0.1")),
    noRedact: Options.boolean("no-redact").pipe(Options.withDefault(false)),
    noOpen: Options.boolean("no-open").pipe(Options.withDefault(false)),
    priceTable: priceTableOption,
    json: jsonOption,
  },
  (opts) =>
    runCli(opts.json, async () => {
      const table = await loadPriceTable(opts.priceTable);
      const { startUiFromInput } = await import("../ui/server");
      const started = await startUiFromInput({
        input: opts.in,
        host: opts.host,
        port: opts.port,
        redact: !opts.noRedact,
        open: !opts.noOpen,
        priceTable: table,
      });
      if (opts.json) {
        await ConsoleLog(
          JSON.stringify({
            ok: true,
            command: "ui",
            url: started.url,
            host: started.host,
            port: started.port,
            redacted: started.redacted,
            in: opts.in,
          }),
        );
      } else {
        await ConsoleLog(
          [
            "TraceKit failure-cluster dashboard",
            started.url,
            `bind=${started.host} redacted=${started.redacted}`,
            "Localhost only. This view ranks failure clusters; it is not a session viewer.",
            "Press Ctrl+C to stop.",
          ].join("\n"),
        );
      }
      await waitForShutdown(started.close);
    }),
);

export const rootCommand = Command.make("tracekit").pipe(
  Command.withSubcommands([
    ingestCommand,
    reportCommand,
    exportCommand,
    searchCommand,
    rebuildIndexCommand,
    validateCommand,
    hookCommand,
    atlasCommand,
    uiCommand,
  ]),
);

function runCli(json: boolean, fn: () => Promise<void>) {
  return Effect.tryPromise({
    try: fn,
    catch: (error) => error,
  }).pipe(
    Effect.catchAll((error) =>
      Effect.sync(() => {
        const traced = toTracekitError(error);
        process.stderr.write(`${formatError(traced, json || wantsJsonErrors())}\n`);
        process.exitCode = traced.exitCode;
      }),
    ),
  );
}

function wantsJsonErrors(): boolean {
  return process.argv.includes("--json");
}

async function ConsoleLog(text: string): Promise<void> {
  await Effect.runPromise(Console.log(text));
}

function toFilter(opts: {
  harness: Option.Option<(typeof harnessChoice)[number]>;
  detector: ReadonlyArray<(typeof detectorChoice)[number]>;
  severity: ReadonlyArray<(typeof severityChoice)[number]>;
  model: ReadonlyArray<string>;
  since: Option.Option<string>;
  until: Option.Option<string>;
}): SessionFilter {
  return {
    harnesses: Option.isSome(opts.harness) ? [opts.harness.value as HarnessName] : undefined,
    detectors: opts.detector.length > 0 ? ([...opts.detector] as DetectorId[]) : undefined,
    severities: opts.severity.length > 0 ? ([...opts.severity] as Severity[]) : undefined,
    models: opts.model.length > 0 ? [...opts.model] : undefined,
    since: Option.isSome(opts.since) ? opts.since.value : undefined,
    until: Option.isSome(opts.until) ? opts.until.value : undefined,
  };
}

function hasLlmOnlyFlags(opts: {
  llmProvider: Option.Option<LlmProviderId>;
  llmModel: Option.Option<string>;
  llmEndpoint: Option.Option<string>;
  maxLlmTokens: Option.Option<number>;
  maxLlmCost: Option.Option<number>;
  llmTimeoutMs: Option.Option<number>;
  llmCache: Option.Option<string>;
}): boolean {
  return (
    Option.isSome(opts.llmProvider) ||
    Option.isSome(opts.llmModel) ||
    Option.isSome(opts.llmEndpoint) ||
    Option.isSome(opts.maxLlmTokens) ||
    Option.isSome(opts.maxLlmCost) ||
    Option.isSome(opts.llmTimeoutMs) ||
    Option.isSome(opts.llmCache)
  );
}

async function resolveNameClustersOptions(opts: {
  in: string;
  llmProvider: Option.Option<LlmProviderId>;
  llmModel: Option.Option<string>;
  llmEndpoint: Option.Option<string>;
  maxLlmTokens: Option.Option<number>;
  maxLlmCost: Option.Option<number>;
  llmTimeoutMs: Option.Option<number>;
  llmCache: Option.Option<string>;
}) {
  const defaults = defaultNameClustersOptions();
  const providerId = (
    Option.isSome(opts.llmProvider)
      ? opts.llmProvider.value
      : parseProviderEnv(process.env["TRACEKIT_LLM_PROVIDER"]) ?? "openai"
  ) as LlmProviderId;
  const model = Option.isSome(opts.llmModel)
    ? opts.llmModel.value
    : process.env["TRACEKIT_LLM_MODEL"]?.trim() || defaultModel(providerId);
  const endpoint = Option.isSome(opts.llmEndpoint)
    ? opts.llmEndpoint.value
    : process.env["TRACEKIT_LLM_ENDPOINT"]?.trim() || defaultEndpoint(providerId);
  const maxTokens = Option.isSome(opts.maxLlmTokens) ? opts.maxLlmTokens.value : defaults.maxTokens;
  const maxCostUsd = Option.isSome(opts.maxLlmCost) ? opts.maxLlmCost.value : defaults.maxCostUsd;
  const timeoutMs = Option.isSome(opts.llmTimeoutMs) ? opts.llmTimeoutMs.value : defaults.timeoutMs;
  if (maxTokens < 1) throw usageError("--max-llm-tokens must be >= 1");
  if (maxCostUsd < 0) throw usageError("--max-llm-cost must be >= 0");
  if (timeoutMs < 1) throw usageError("--llm-timeout-ms must be >= 1");
  if (!model.trim()) throw usageError("--llm-model must be non-empty");
  if (!endpoint.trim()) throw usageError("--llm-endpoint must be non-empty");
  try {
    assertSafeEndpoint(endpoint);
  } catch (error) {
    throw usageError(error instanceof Error ? error.message : String(error));
  }
  if (Option.isSome(opts.llmCache) && opts.llmCache.value === opts.in) {
    throw usageError("--llm-cache must not point at the report input file");
  }
  return {
    provider: createHttpLlmProvider({
      provider: providerId,
      model,
      endpoint,
      apiKey: resolveApiKey(providerId),
    }),
    cachePath: Option.isSome(opts.llmCache) ? opts.llmCache.value : await defaultClusterNameCachePath(opts.in),
    maxTokens,
    maxCostUsd,
    timeoutMs,
  };
}

function parseProviderEnv(value: string | undefined): LlmProviderId | undefined {
  if (!value) return undefined;
  if ((LLM_PROVIDERS as readonly string[]).includes(value)) return value as LlmProviderId;
  throw usageError(`TRACEKIT_LLM_PROVIDER must be ${LLM_PROVIDERS.join("|")}`);
}

async function loadPriceTable(path: Option.Option<string>): Promise<PriceTable> {
  if (Option.isNone(path)) return DEFAULT_PRICE_TABLE;
  try {
    return parsePriceTable(JSON.parse(await readFile(path.value, "utf8")));
  } catch (error) {
    throw usageError(`invalid --price-table ${path.value}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function waitForShutdown(close: () => Promise<void>): Promise<void> {
  await new Promise<void>((resolve) => {
    const stop = () => {
      void close().finally(() => resolve());
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}

async function checkExistingExport(input: string) {
  const info = await stat(input).catch(() => undefined);
  if (!info) throw missingStoreError(input);
  if (info.isDirectory()) {
    throw usageError("--check-redaction requires an ATIF export file, not a store directory");
  }
  const text =
    input.endsWith(".atif.tar.zst") || input.endsWith(".tar.zst")
      ? (await readAtifInput(input)).jsonl
      : await readFile(input, "utf8");
  const findings = scanJsonl(text);
  return {
    ok: findings.length === 0,
    command: "export" as const,
    check_redaction: true,
    in: input,
    finding_count: findings.length,
    findings,
  };
}

function assertExportSchema(format: "evals" | "sft" | "dpo", body: string): void {
  const result =
    format === "evals" ? validateEvalJsonl(body) : format === "sft" ? validateSftJsonl(body) : validateDpoJsonl(body);
  if (!result.ok) {
    throw invalidDataError(`${format} export failed validation: ${result.issues[0]?.message ?? "unknown"}`);
  }
}

function parseEvalCases(body: string): EvalCase[] {
  return body
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as EvalCase);
}

async function writePrivateExport(path: string, body: string): Promise<void> {
  const lines = body.endsWith("\n") ? body.slice(0, -1).split("\n") : body.split("\n");
  const { writeStreamAtomic } = await import("../io/atomic");
  await writeStreamAtomic(path, async (handle) => {
    for (const line of lines) {
      await handle.write(`${line}\n`);
    }
  });
}

export type { NormalizedSession };
export { isTracekitError, TracekitError };
