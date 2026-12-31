import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../io/atomic";
import { parseClusterNameOutput } from "./schema";
import type { ClusterName, ClusterSummaryPayload } from "./types";
import { clusterSummaryHashInput } from "./summary";

export class InvalidClusterNameCacheError extends Error {
  constructor(path: string, reason: string) {
    super(`refusing to use ${path} as an LLM cluster-name cache: ${reason}`);
    this.name = "InvalidClusterNameCacheError";
  }
}

export interface ClusterNameCacheFile {
  version: 1;
  entries: Record<string, ClusterName & { provider: string; model: string; namespace?: string }>;
}

export function clusterNameCacheKey(
  payload: ClusterSummaryPayload,
  provider: string,
  model: string,
  namespace = "",
): string {
  return createHash("sha256")
    .update(JSON.stringify({ provider, model, namespace, summary: clusterSummaryHashInput(payload) }))
    .digest("hex");
}

export async function loadClusterNameCache(path: string): Promise<ClusterNameCacheFile> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error) || isUnreadableCachePath(error)) return emptyCache();
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new InvalidClusterNameCacheError(path, "existing file is not cache JSON");
  }
  if (!isCacheFile(parsed)) {
    throw new InvalidClusterNameCacheError(path, "existing file is not a supported cache document");
  }
  const entries: ClusterNameCacheFile["entries"] = {};
  for (const [key, value] of Object.entries(parsed.entries)) {
    if (!isCacheEntry(value)) continue;
    const name = parseClusterNameOutput({ label: value.label, summary: value.summary });
    if (!name) continue;
    entries[key] = {
      ...name,
      provider: value.provider,
      model: value.model,
      ...(typeof value.namespace === "string" ? { namespace: value.namespace } : {}),
    };
  }
  return { version: 1, entries };
}

export async function saveClusterNameCache(path: string, cache: ClusterNameCacheFile): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(cache, null, 2)}\n`, 0o600);
}

export function emptyCache(): ClusterNameCacheFile {
  return { version: 1, entries: {} };
}

function isCacheFile(value: unknown): value is ClusterNameCacheFile {
  return isObject(value) && value["version"] === 1 && isObject(value["entries"]);
}

function isCacheEntry(
  value: unknown,
): value is ClusterName & { provider: string; model: string; namespace?: string } {
  return (
    isObject(value) &&
    typeof value["label"] === "string" &&
    typeof value["summary"] === "string" &&
    typeof value["provider"] === "string" &&
    typeof value["model"] === "string"
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNotFound(error: unknown): boolean {
  return isObject(error) && error["code"] === "ENOENT";
}

function isUnreadableCachePath(error: unknown): boolean {
  return isObject(error) && (error["code"] === "ENOTDIR" || error["code"] === "EACCES" || error["code"] === "EPERM");
}
