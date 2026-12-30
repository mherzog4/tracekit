import type { AtifDocument, TrajectoryBundle } from "../atif/types.ts"

export type HarnessId = "claude-code" | "codex" | "pi"

export interface DiscoveredSession {
  harness: HarnessId
  path: string
  session_id?: string
  cwd?: string
}

export interface AdapterOptions {
  path?: string
  home?: string
  cwd?: string
}

export interface ParseResult {
  harness: HarnessId
  source_path: string
  document: AtifDocument
  warnings: string[]
}

export interface HarnessAdapter {
  id: HarnessId
  discover(options?: AdapterOptions): Promise<DiscoveredSession[]>
  parse(path: string, options?: AdapterOptions): Promise<ParseResult>
}

export function homeDir(override?: string): string {
  return override ?? process.env.HOME ?? process.env.USERPROFILE ?? ""
}

export type { TrajectoryBundle }
