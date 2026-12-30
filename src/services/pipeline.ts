import { Effect, Stream } from "effect"
import { createHash } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { mergeDocuments, serializeDocument } from "../atif/document.ts"
import { findingsToExtensionRows } from "../atif/failures.ts"
import type { AtifDocument } from "../atif/types.ts"
import { validateAtifText } from "../atif/validator.ts"
import { discoverSessions, parseSession, resolveHarnesses, type HarnessId } from "../adapters/index.ts"
import { analyzeDocument, documentToDetectorView } from "../detectors/index.ts"
import type { FailureFinding } from "../detectors/types.ts"
import { documentToEvalRows } from "../export/evals.ts"
import { redactDocument, redactUnknownValue } from "../redact/redactor.ts"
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
        ? await discoverPath(options.path, harnesses, options.home)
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
                  const id = storeId(session.harness, session.path, parsed.document)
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

function storeId(harness: HarnessId, sourcePath: string, document: AtifDocument): string {
  const session = document.sessions[0]?.session_id ?? document.trajectories[0]?.record.trajectory_id ?? "session"
  const digest = createHash("sha256").update(resolve(sourcePath)).digest("hex").slice(0, 10)
  return `${harness}-${session}-${digest}`
}

async function discoverPath(path: string, harnesses: HarnessId[], home?: string) {
  if (harnesses.length === 1) {
    return discoverSessions(harnesses, { path, home })
  }
  const inferred = inferHarnessFromPath(path)
  if (inferred) return discoverSessions([inferred], { path, home })
  const found = []
  for (const harness of harnesses) {
    try {
      found.push(...(await discoverSessions([harness], { path, home })))
    } catch {
      // Path may not match this harness layout.
    }
  }
  if (found.length === 0) {
    throw new Error("Could not infer harness from --path; pass --harness claude-code|codex|pi")
  }
  return found
}

function inferHarnessFromPath(path: string): HarnessId | undefined {
  if (path.includes(".claude") || path.includes("/projects/") || path.includes("claude-code")) return "claude-code"
  if (path.includes(".codex") || path.includes("rollout-") || path.includes("/codex/")) return "codex"
  if (path.includes(".pi") || path.includes("/sessions/--") || path.includes("/pi/")) return "pi"
  return undefined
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
      const prepared: AtifDocument[] = []
      const evalChunks: string[] = []
      for (const item of docs) {
        const analysis = analyzeDocument(documentToDetectorView(item.document))
        let document = item.document
        let findings = analysis.findings
        if (redact) {
          document = redactDocument(document).document
          findings = redactUnknownValue(findings) as typeof findings
        }
        if (options.format === "atif") {
          prepared.push({
            ...document,
            extensions: [...document.extensions, ...findingsToExtensionRows(findings)],
          })
        } else {
          const rows = documentToEvalRows(document, findings).map((row) => (redact ? redactUnknownValue(row) : row))
          evalChunks.push(rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""))
        }
      }
      const text =
        options.format === "atif"
          ? toNdjson(serializeDocument(mergeDocuments(prepared)))
          : evalChunks.join("")
      if (options.out) {
        await mkdir(join(options.out, ".."), { recursive: true }).catch(() => undefined)
        await writeFile(options.out, text, "utf8")
      }
      return { text, redacted: redact, format: options.format }
    },
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  })

export type { ReportPayload }
