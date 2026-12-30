import { createReadStream } from "node:fs"
import { createInterface } from "node:readline"
import { gunzipSync, zstdDecompressSync } from "node:zlib"
import { readFile } from "node:fs/promises"

export interface JsonlLine {
  line: number
  raw: string
  value: unknown
}

export interface JsonlReadResult {
  lines: JsonlLine[]
  tornFinalLine: boolean
  skippedEmpty: number
}

function decodeBuffer(path: string, buf: Buffer): string {
  if (path.endsWith(".zst") || path.endsWith(".jsonl.zst")) {
    return zstdDecompressSync(buf).toString("utf8")
  }
  if (path.endsWith(".gz") || path.endsWith(".jsonl.gz")) {
    return gunzipSync(buf).toString("utf8")
  }
  return buf.toString("utf8")
}

export async function readTextFile(path: string): Promise<string> {
  const buf = await readFile(path)
  return decodeBuffer(path, buf)
}

/**
 * Parse NDJSON, tolerating a torn/unparseable final line (crash write).
 * Intermediate unparseable lines throw.
 */
export function parseJsonlText(text: string, options?: { tolerateTornFinal?: boolean }): JsonlReadResult {
  const tolerateTornFinal = options?.tolerateTornFinal ?? true
  const rawLines = text.split(/\r?\n/)
  const lines: JsonlLine[] = []
  let tornFinalLine = false
  let skippedEmpty = 0

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i] ?? ""
    const lineNo = i + 1
    if (raw.trim() === "") {
      skippedEmpty += 1
      continue
    }
    try {
      lines.push({ line: lineNo, raw, value: JSON.parse(raw) })
    } catch (error) {
      const isLastContent = rawLines.slice(i + 1).every((rest) => rest.trim() === "")
      if (tolerateTornFinal && isLastContent) {
        tornFinalLine = true
        break
      }
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`Invalid JSON on line ${lineNo}: ${message}`)
    }
  }

  return { lines, tornFinalLine, skippedEmpty }
}

export async function readJsonlFile(
  path: string,
  options?: { tolerateTornFinal?: boolean },
): Promise<JsonlReadResult> {
  const text = await readTextFile(path)
  return parseJsonlText(text, options)
}

export async function* iterateJsonlFile(path: string): AsyncGenerator<JsonlLine> {
  if (path.endsWith(".zst") || path.endsWith(".gz") || path.endsWith(".jsonl.zst") || path.endsWith(".jsonl.gz")) {
    const parsed = await readJsonlFile(path)
    for (const line of parsed.lines) yield line
    return
  }

  const stream = createReadStream(path, { encoding: "utf8" })
  const rl = createInterface({ input: stream, crlfDelay: Infinity })
  let lineNo = 0
  let pending: { line: number; raw: string } | undefined

  for await (const raw of rl) {
    lineNo += 1
    if (pending) {
      if (pending.raw.trim() !== "") {
        yield { line: pending.line, raw: pending.raw, value: JSON.parse(pending.raw) }
      }
    }
    pending = { line: lineNo, raw }
  }

  if (pending && pending.raw.trim() !== "") {
    try {
      yield { line: pending.line, raw: pending.raw, value: JSON.parse(pending.raw) }
    } catch {
      // Torn final line: ignore.
    }
  }
}

export function toNdjson(records: unknown[]): string {
  return records.map((record) => JSON.stringify(record)).join("\n") + (records.length > 0 ? "\n" : "")
}
