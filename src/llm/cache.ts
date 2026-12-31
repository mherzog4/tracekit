import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../io/atomic";
import { parseClusterNameOutput } from "./schema";
import type { ClusterName, ClusterSummaryPayload } from "./types";
import { clusterSummaryHashInput } from "./summary";

export interface ClusterNameCacheFile {
  version: 1;
  entries: Record<string, ClusterName & { provider: string; model: string }>;
}

export function clusterNameCacheKey(
  payload: ClusterSummaryPayload,
  provider: string,
  model: string,
): string {
  return createHash("sha256")
    .update(JSON.stringify({ provider, model, summary: clusterSummaryHashInput(payload) }))
    .digest("hex");
}

export async function loadClusterNameCache(path: string): Promise<ClusterNameCacheFile> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
    if (!isCacheFile(parsed)) return emptyCache();
    const entries: ClusterNameCacheFile["entries"] = {};
    for (const [key, value] of Object.entries(parsed.entries)) {
      if (!isCacheEntry(value)) continue;
      const name = parseClusterNameOutput({ label: value.label, summary: value.summary });
      if (!name) continue;
      entries[key] = { ...name, provider: value.provider, model: value.model };
    }
    return { version: 1, entries };
  } catch {
    return emptyCache();
  }
}

export async function saveClusterNameCache(path: string, cache: ClusterNameCacheFile): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(cache, null, 2)}\n`, 0o600);
}

export function emptyCache(): ClusterNameCacheFile {
  return { version: 1, entries: {} };
}

function isCacheFile(value: unknown): value is ClusterNameCacheFile {
  return (
    isObject(value) &&
    value["version"] === 1 &&
    isObject(value["entries"])
  );
}

function isCacheEntry(
  value: unknown,
): value is ClusterName & { provider: string; model: string } {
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
