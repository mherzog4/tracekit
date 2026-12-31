import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "../io/atomic";

export interface HookSessionState {
  fingerprint: string;
  continue_count: number;
  last_run_at: string;
}

export interface HookStateFile {
  version: 1;
  sessions: Record<string, HookSessionState>;
}

export function hookStatePath(storeDir: string): string {
  return join(storeDir, "hook-state.json");
}

export async function readHookState(storeDir: string): Promise<HookStateFile> {
  try {
    const parsed = JSON.parse(await readFile(hookStatePath(storeDir), "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && (parsed as HookStateFile).sessions) {
      return {
        version: 1,
        sessions: { ...(parsed as HookStateFile).sessions },
      };
    }
  } catch {
    // Missing or unreadable state is treated as empty so hooks stay fail-open.
  }
  return { version: 1, sessions: {} };
}

export async function writeHookState(storeDir: string, state: HookStateFile): Promise<void> {
  await writeFileAtomic(hookStatePath(storeDir), `${JSON.stringify(state, null, 2)}\n`, 0o600);
}

export function nextContinueCount(
  previous: HookSessionState | undefined,
  fingerprint: string,
): number {
  if (!previous || previous.fingerprint !== fingerprint) return 0;
  return previous.continue_count;
}
