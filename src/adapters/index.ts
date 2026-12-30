import { claudeCodeAdapter } from "./claude-code.ts"
import { codexAdapter } from "./codex.ts"
import { piAdapter } from "./pi.ts"
import type { AdapterOptions, DiscoveredSession, HarnessAdapter, HarnessId, ParseResult } from "./types.ts"

export const ADAPTERS: Record<HarnessId, HarnessAdapter> = {
  "claude-code": claudeCodeAdapter,
  codex: codexAdapter,
  pi: piAdapter,
}

export const HARNESS_IDS = Object.keys(ADAPTERS) as HarnessId[]

export function resolveHarnesses(value?: string): HarnessId[] {
  if (!value || value === "all") return HARNESS_IDS
  const ids = value.split(",").map((item) => item.trim()) as HarnessId[]
  for (const id of ids) {
    if (!ADAPTERS[id]) {
      throw new Error(`Unknown harness '${id}'. Expected one of: ${HARNESS_IDS.join(", ")}, all`)
    }
  }
  return ids
}

export async function discoverSessions(harnesses: HarnessId[], options?: AdapterOptions): Promise<DiscoveredSession[]> {
  const out: DiscoveredSession[] = []
  for (const id of harnesses) {
    out.push(...(await ADAPTERS[id].discover(options)))
  }
  return out
}

export async function parseSession(harness: HarnessId, path: string, options?: AdapterOptions): Promise<ParseResult> {
  return ADAPTERS[harness].parse(path, options)
}

export type { HarnessId, DiscoveredSession, ParseResult }
