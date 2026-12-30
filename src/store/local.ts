import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { AtifDocument } from "../atif/types.ts"
import { serializeDocument } from "../atif/document.ts"
import { toNdjson } from "../util/jsonl.ts"
import { validateAtifText } from "../atif/validator.ts"

export interface StoreIndexEntry {
  id: string
  harness: string
  source_path: string
  output_path: string
  ingested_at: string
  trajectory_count: number
  warnings: string[]
}

export interface StoreIndex {
  version: 1
  sessions: StoreIndexEntry[]
}

export function defaultStoreDir(cwd = process.cwd()): string {
  return join(cwd, ".tracekit")
}

export async function ensureStore(dir: string): Promise<void> {
  await mkdir(join(dir, "sessions"), { recursive: true, mode: 0o700 })
}

export async function readIndex(dir: string): Promise<StoreIndex> {
  try {
    const raw = await readFile(join(dir, "index.json"), "utf8")
    return JSON.parse(raw) as StoreIndex
  } catch {
    return { version: 1, sessions: [] }
  }
}

export async function writeIndex(dir: string, index: StoreIndex): Promise<void> {
  const indexPath = join(dir, "index.json")
  await writeFile(indexPath, JSON.stringify(index, null, 2) + "\n", { encoding: "utf8", mode: 0o600 })
  await chmod(indexPath, 0o600)
}

export async function writeSessionDocument(dir: string, id: string, doc: AtifDocument): Promise<string> {
  await ensureStore(dir)
  const output = join(dir, "sessions", `${id}.atif.jsonl`)
  const text = toNdjson(serializeDocument(doc))
  const validation = validateAtifText(text)
  if (!validation.ok) {
    throw new Error(`Refusing to write invalid ATIF for ${id}: ${validation.issues.map((issue) => issue.message).join("; ")}`)
  }
  await writeFile(output, text, { encoding: "utf8", mode: 0o600 })
  await chmod(output, 0o600)
  return output
}

export async function loadStoreDocuments(dir: string): Promise<Array<{ path: string; text: string }>> {
  const sessionsDir = join(dir, "sessions")
  let names: string[] = []
  try {
    names = await readdir(sessionsDir)
  } catch {
    return []
  }
  const out: Array<{ path: string; text: string }> = []
  for (const name of names.filter((item) => item.endsWith(".atif.jsonl")).sort()) {
    const path = join(sessionsDir, name)
    out.push({ path, text: await readFile(path, "utf8") })
  }
  return out
}
