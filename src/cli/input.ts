import { readFile, stat } from "node:fs/promises";
import { loadAtifSessions, looksLikeAtifJsonl, readAtifInput } from "../atif/load";
import { runDetectors } from "../detectors/index";
import type { Finding, NormalizedSession } from "../model/types";
import { readCachedSessions } from "../store/index-db";
import { missingStoreError } from "./errors";

export interface LoadedTracekitInput {
  sessions: NormalizedSession[];
  blobs: Map<string, Uint8Array>;
  findingsFor: (session: NormalizedSession) => Finding[];
}

export async function loadTracekitInput(input: string): Promise<LoadedTracekitInput> {
  if (input.endsWith(".atif.tar.zst") || input.endsWith(".tar.zst")) {
    const loaded = await readAtifInput(input);
    return { sessions: await loadAtifSessions(input), blobs: loaded.blobs, findingsFor: runDetectors };
  }
  const info = await stat(input).catch(() => undefined);
  if (!info) throw missingStoreError(input);
  if (info.isFile()) {
    const text = await readFile(input, "utf8");
    if (
      looksLikeAtifJsonl(text) ||
      input.endsWith(".jsonl") ||
      input.endsWith(".atif.jsonl") ||
      input.endsWith(".atif-e.jsonl")
    ) {
      return { sessions: await loadAtifSessions(input), blobs: new Map(), findingsFor: runDetectors };
    }
  }
  const cached = await readCachedSessions(input);
  const findingsBySession = new Map(cached.map((item) => [item.session.sessionId, item.findings]));
  return {
    sessions: cached.map((item) => item.session),
    blobs: new Map(),
    findingsFor: (session) => findingsBySession.get(session.sessionId) ?? runDetectors(session),
  };
}
