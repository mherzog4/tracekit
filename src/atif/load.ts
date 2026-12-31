import { readFile } from "node:fs/promises";
import { hydrateAtifJsonl, readAtifTarZst, type ArchiveReadOptions } from "./archive";
import { consolidateEventsJsonl } from "./consolidate";
import { sessionsFromAtifJsonl } from "./from-atif";
import type { NormalizedSession } from "../model/types";
import { validateAtifJsonl, type ValidationResult } from "./validator";

export async function readAtifInput(
  path: string,
  options: ArchiveReadOptions = {},
): Promise<{ jsonl: string; documentType?: "events" | "trajectories"; blobs: Map<string, Uint8Array> }> {
  if (path.endsWith(".atif.tar.zst") || path.endsWith(".tar.zst")) {
    const bytes = await readFile(path);
    const archive = readAtifTarZst(bytes, options);
    const jsonl = hydrateAtifJsonl(archive.jsonl, archive.blobs, options);
    return { jsonl, documentType: sniffDocumentType(jsonl), blobs: archive.blobs };
  }
  const jsonl = await readFile(path, "utf8");
  return { jsonl, documentType: sniffDocumentType(jsonl), blobs: new Map() };
}

export async function loadAtifSessions(
  path: string,
  options: ArchiveReadOptions = {},
): Promise<NormalizedSession[]> {
  const { jsonl, documentType } = await readAtifInput(path, options);
  if (documentType === "events") {
    return sessionsFromAtifJsonl(consolidateEventsJsonl(jsonl), path);
  }
  return sessionsFromAtifJsonl(jsonl, path);
}

export function sniffDocumentType(text: string): "events" | "trajectories" | undefined {
  const first = text.split(/\r?\n/).find((line) => line.trim() !== "");
  if (!first) return undefined;
  try {
    const parsed = JSON.parse(first) as { type?: string; meta?: { document_type?: string } };
    if (parsed.type !== "meta") return undefined;
    if (parsed.meta?.document_type === "events" || parsed.meta?.document_type === "trajectories") {
      return parsed.meta.document_type;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function looksLikeAtifJsonl(text: string): boolean {
  return sniffDocumentType(text) !== undefined;
}

export function validateAtifInput(text: string): ValidationResult {
  const documentType = sniffDocumentType(text);
  if (documentType === "events") {
    const events = validateAtifJsonl(text, { strict: true });
    if (!events.ok) return events;
    const consolidated = consolidateEventsJsonl(text);
    return validateAtifJsonl(consolidated, { strict: true });
  }
  return validateAtifJsonl(text, { strict: true });
}
