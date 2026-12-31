import { createHash } from "node:crypto";
import { ATIF_INLINE_PREVIEW_BYTES } from "./constants";

export interface BlobPayload {
  digest: string;
  hex: string;
  bytes: Uint8Array;
  mediaType: string;
  uri: string;
}

export interface PreviewOptions {
  thresholdBytes?: number;
  archiveBlobs?: boolean;
}

export interface PreviewResult {
  jsonl: string;
  blobs: BlobPayload[];
}

export function applyAtifPreviews(jsonl: string, options: PreviewOptions = {}): PreviewResult {
  const threshold = options.thresholdBytes ?? ATIF_INLINE_PREVIEW_BYTES;
  const archiveBlobs = options.archiveBlobs ?? false;
  const blobs = new Map<string, BlobPayload>();
  const rawLines = jsonl.split(/\r?\n/);
  const trailing = rawLines[rawLines.length - 1] === "";
  const lines = trailing ? rawLines.slice(0, -1) : rawLines;
  const out = lines.map((line) => {
    if (line.trim() === "") return line;
    const parsed = JSON.parse(line) as Record<string, unknown>;
    previewRecord(parsed, threshold, archiveBlobs, blobs);
    return JSON.stringify(parsed);
  });
  return {
    jsonl: out.join("\n") + (out.length > 0 ? "\n" : ""),
    blobs: [...blobs.values()],
  };
}

function previewRecord(
  record: Record<string, unknown>,
  threshold: number,
  archiveBlobs: boolean,
  blobs: Map<string, BlobPayload>,
): void {
  if (record["type"] === "step") {
    const step = asObject(record["step"]);
    if (!step) return;
    previewStep(step, threshold, archiveBlobs, blobs);
  }
}

function previewStep(
  step: Record<string, unknown>,
  threshold: number,
  archiveBlobs: boolean,
  blobs: Map<string, BlobPayload>,
): void {
  const content = Array.isArray(step["content"]) ? step["content"] : [];
  for (const part of content) {
    if (part && typeof part === "object") {
      previewContentPart(part as Record<string, unknown>, threshold, archiveBlobs, blobs);
    }
  }
  const actions = Array.isArray(step["actions"]) ? step["actions"] : [];
  for (const action of actions) {
    if (!action || typeof action !== "object") continue;
    previewAction(action as Record<string, unknown>, threshold, archiveBlobs, blobs);
  }
}

function previewAction(
  action: Record<string, unknown>,
  threshold: number,
  archiveBlobs: boolean,
  blobs: Map<string, BlobPayload>,
): void {
  const args = asObject(action["arguments"]);
  if (args) {
    const encoded = JSON.stringify(args);
    const bytes = Buffer.byteLength(encoded, "utf8");
    if (bytes > threshold) {
      action["arguments"] = sampleJson(args, threshold);
      recordTruncation(action, "arguments", bytes, "head", archiveBlobs, blobs, encoded, "application/json");
    }
  }
  const output = Array.isArray(action["output"]) ? action["output"] : [];
  for (const part of output) {
    if (part && typeof part === "object") {
      previewContentPart(part as Record<string, unknown>, threshold, archiveBlobs, blobs);
    }
  }
}

function previewContentPart(
  part: Record<string, unknown>,
  threshold: number,
  archiveBlobs: boolean,
  blobs: Map<string, BlobPayload>,
): void {
  if (typeof part["text"] === "string") {
    previewTextField(part, "text", part["text"], threshold, archiveBlobs, blobs);
  }
  const reasoning = asObject(part["reasoning"]);
  if (reasoning && typeof reasoning["text"] === "string") {
    const original = reasoning["text"];
    const bytes = Buffer.byteLength(original, "utf8");
    if (bytes > threshold) {
      reasoning["text"] = utf8HeadTail(original, threshold);
      part["reasoning"] = reasoning;
      recordTruncation(part, "reasoning.text", bytes, "head_tail", archiveBlobs, blobs, original, "text/plain");
    }
  }
  const data = asObject(part["data"]);
  if (data) {
    const encoded = JSON.stringify(data);
    const bytes = Buffer.byteLength(encoded, "utf8");
    if (bytes > threshold) {
      part["data"] = sampleJson(data, threshold);
      recordTruncation(part, "data", bytes, "head", archiveBlobs, blobs, encoded, "application/json");
    }
  }
}

function previewTextField(
  owner: Record<string, unknown>,
  key: string,
  value: string,
  threshold: number,
  archiveBlobs: boolean,
  blobs: Map<string, BlobPayload>,
): void {
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes <= threshold) return;
  owner[key] = utf8HeadTail(value, threshold);
  recordTruncation(owner, key, bytes, "head_tail", archiveBlobs, blobs, value, "text/plain");
}

function recordTruncation(
  owner: Record<string, unknown>,
  key: string,
  originalBytes: number,
  strategy: "head" | "tail" | "head_tail",
  archiveBlobs: boolean,
  blobs: Map<string, BlobPayload>,
  payload: string,
  mediaType: string,
): void {
  const modified = asObject(owner["modified_fields"]) ?? {};
  const existing = asObject(modified[key]) ?? {};
  const truncation: Record<string, unknown> = {
    ...(asObject(existing["truncation"]) ?? {}),
    original_bytes: originalBytes,
    strategy,
  };
  if (archiveBlobs) {
    const blob = storeBlob(payload, mediaType, blobs);
    truncation["blob"] = {
      digest: blob.digest,
      uri: blob.uri,
      media_type: mediaType,
      size_bytes: blob.bytes.byteLength,
    };
  }
  modified[key] = { ...existing, truncation };
  owner["modified_fields"] = modified;
}

function storeBlob(payload: string, mediaType: string, blobs: Map<string, BlobPayload>): BlobPayload {
  const bytes = Buffer.from(payload, "utf8");
  const hex = createHash("sha256").update(bytes).digest("hex");
  const digest = `urn:sha256:${hex}`;
  const existing = blobs.get(hex);
  if (existing) return existing;
  const blob: BlobPayload = {
    digest,
    hex,
    bytes,
    mediaType,
    uri: `blobs/sha256/${hex.slice(0, 2)}/${hex}`,
  };
  blobs.set(hex, blob);
  return blob;
}

export function utf8HeadTail(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  const headBudget = Math.max(1, Math.floor(maxBytes / 2));
  const tailBudget = Math.max(1, maxBytes - headBudget);
  const head = sliceUtf8(buf, 0, headBudget, "head");
  const tail = sliceUtf8(buf, buf.length - tailBudget, buf.length, "tail");
  const preview = `${head}${tail}`;
  if (Buffer.byteLength(preview, "utf8") <= maxBytes) return preview;
  return sliceUtf8(buf, 0, maxBytes, "head");
}

export function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function sliceUtf8(buf: Buffer, start: number, end: number, side: "head" | "tail"): string {
  let from = Math.max(0, start);
  let to = Math.min(buf.length, end);
  if (side === "head") {
    while (to > from && (buf[to - 1]! & 0b1100_0000) === 0b1000_0000) to -= 1;
    if (to > from && (buf[to - 1]! & 0b1100_0000) === 0b1100_0000) to -= 1;
  } else {
    while (from < to && (buf[from]! & 0b1100_0000) === 0b1000_0000) from += 1;
  }
  return buf.subarray(from, to).toString("utf8");
}

function sampleJson(value: Record<string, unknown>, threshold: number): Record<string, unknown> {
  const sampled = sampleValue(value, threshold) as Record<string, unknown>;
  const encoded = JSON.stringify(sampled);
  if (Buffer.byteLength(encoded, "utf8") <= threshold) return sampled;
  return { preview: utf8HeadTail(JSON.stringify(value), Math.max(32, threshold - 32)) };
}

function sampleValue(value: unknown, threshold: number): unknown {
  if (typeof value === "string") {
    return Buffer.byteLength(value, "utf8") > threshold ? utf8HeadTail(value, threshold) : value;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      out.push(sampleValue(item, threshold));
      if (Buffer.byteLength(JSON.stringify(out), "utf8") > threshold) {
        out.pop();
        break;
      }
    }
    return out;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      out[key] = sampleValue(child, Math.max(64, Math.floor(threshold / 2)));
      if (Buffer.byteLength(JSON.stringify(out), "utf8") > threshold) {
        delete out[key];
        break;
      }
    }
    return out;
  }
  return value;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
