import { Effect, Stream } from "effect"
import { mkdir, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { serializeDocument } from "../atif/document.ts"
import { findingsToExtensionRows } from "../atif/failures.ts"
import type { AtifDocument } from "../atif/types.ts"
import { validateAtifText } from "../atif/validator.ts"
import { discoverSessions, parseSession, resolveHarnesses, type HarnessId } from "../adapters/index.ts"
import { analyzeDocument, documentToDetectorView } from "../detectors/index.ts"
import type { FailureFinding } from "../detectors/types.ts"
import { documentToEvalRows } from "../export/evals.ts"
import { redactDocument } from "../redact/redactor.ts"
import { buildReport, renderMarkdown, type ReportPayload } from "../report/format.ts"
import {
  defaultStoreDir,
  ensureStore,
  loadStoreDocuments,
  readIndex,
  writeIndex,
  writeSessionDocument,
} from "../store/local.ts"
import { readTextFile, toNdjson } from "../util/jsonl.ts"

export interface IngestOptions {
  harness?: string
  path?: string
  home?: string
  cwd?: string
  out?: string
}

export interface IngestResult {
  schema: "tracekit.ingest.v1"
  store: string
  ingested: Array<{
    harness: string
    source_path: string
    output_path: string
    trajectories: number
    warnings: string[]
  }>
}

export const ingestSessions = (options: IngestOptions) =>
  Effect.tryPromise({
    try: async () => {
      const harnesses = resolveHarnesses(options.harness)
      const store = options.out ?? defaultStoreDir(options.cwd)
      await ensureStore(store)
      const discovered = options.path
        ? harnesses.length === 1
          ? [{ harness: harnesses[0] as HarnessId, path: options.path }]
          : await inferPathHarness(options.path, harnesses)
        : await discoverSessions(harnesses, { home: options.home, cwd: options.cwd })

      const index = await readIndex(store)
      const ingested: IngestResult["ingested"] = []

      await Effect.runPromise(
        Stream.runDrain(
          Stream.fromIterable(discovered).pipe(
            Stream.mapEffect((session) =>
              Effect.tryPromise({
                try: async () => {
                  const parsed = await parseSession(session.harness, session.path, { path: session.path, home: options.home })
                  const id = `${session.harness}-${basename(session.path).replace(/\.jsonl(\.zst)?$/, "")}`
                  const output_path = await writeSessionDocument(store, id, parsed.document)
                  const entry = {
                    id,
                    harness: session.harness,
                    source_path: session.path,
                    output_path,
                    ingested_at: new Date().toISOString(),
                    trajectory_count: parsed.document.trajectories.length,
                    warnings: parsed.warnings,
                  }
                  index.sessions = [...index.sessions.filter((item) => item.id !== id), entry]
                  ingested.push({
                    harness: session.harness,
                    source_path: session.path,
                    output_path,
                    trajectories: parsed.document.trajectories.length,
                    warnings: parsed.warnings,
                  })
                },
                catch: (error) => (error instanceof Error ? error : new Error(String(error))),
              }),
            ),
          ),
        ),
      )

      await writeIndex(store, index)
      const result: IngestResult = { schema: "tracekit.ingest.v1", store, ingested }
      return result
    },
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  })

async function inferPathHarness(path: string, harnesses: HarnessId[]) {
  if (path.includes(".claude") || path.includes("/projects/")) return [{ harness: "claude-code" as const, path }]
  if (path.includes(".codex") || path.includes("rollout-")) return [{ harness: "codex" as const, path }]
  if (path.includes(".pi") || path.includes("/sessions/--")) return [{ harness: "pi" as const, path }]
  if (harnesses.length === 1) return [{ harness: harnesses[0] as HarnessId, path }]
  throw new Error("Could not infer harness from --path; pass --harness claude-code|codex|pi")
}

async function loadDocuments(input: { store?: string; path?: string }): Promise<Array<{ path: string; document: AtifDocument }>> {
  const texts: Array<{ path: string; text: string }> = []
  if (input.path) {
    texts.push({ path: input.path, text: await readTextFile(input.path) })
  } else {
    texts.push(...(await loadStoreDocuments(input.store ?? defaultStoreDir())))
  }
  return texts.map((item) => {
    const validation = validateAtifText(item.text)
    if (!validation.ok || !validation.document) {
      throw new Error(`Invalid ATIF ${item.path}: ${validation.issues.map((issue) => issue.message).join("; ")}`)
    }
    return { path: item.path, document: validation.document }
  })
}

export const buildFailureReport = (options: { store?: string; path?: string; format?: "md" | "json" }) =>
  Effect.tryPromise({
    try: async () => {
      const docs = await loadDocuments(options)
      const findings: FailureFinding[] = []
      let trajectories = 0
      for (const item of docs) {
        trajectories += item.document.trajectories.length
        const analysis = analyzeDocument(documentToDetectorView(item.document))
        findings.push(...analysis.findings)
      }
      const { clusterFindings } = await import("../detectors/index.ts")
      const clean = buildReport({
        documents: docs.length,
        trajectories,
        findings,
        clusters: clusterFindings(findings),
      })
      return {
        report: clean,
        text: options.format === "md" ? renderMarkdown(clean) : JSON.stringify(clean, null, 2) + "\n",
      }
    },
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  })

export const exportDataset = (options: {
  store?: string
  path?: string
  format: "atif" | "evals"
  out?: string
  redact?: boolean
}) =>
  Effect.tryPromise({
    try: async () => {
      const docs = await loadDocuments(options)
      const redact = options.redact !== false
      const chunks: string[] = []
      for (const item of docs) {
        const analysis = analyzeDocument(documentToDetectorView(item.document))
        let document = item.document
        if (options.format === "atif") {
          document = {
            ...document,
            extensions: [...document.extensions, ...findingsToExtensionRows(analysis.findings)],
          }
        }
        if (redact) document = redactDocument(document).document
        if (options.format === "atif") {
          chunks.push(toNdjson(serializeDocument(document)))
        } else {
          const rows = documentToEvalRows(document, analysis.findings)
          chunks.push(rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""))
        }
      }
      const text = chunks.join("")
      if (options.out) {
        await mkdir(join(options.out, ".."), { recursive: true }).catch(() => undefined)
        await writeFile(options.out, text, "utf8")
      }
      return { text, redacted: redact, format: options.format }
    },
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  })

export type { ReportPayload }
