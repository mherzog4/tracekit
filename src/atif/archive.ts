import { createHash } from "node:crypto";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { ATIF_ARCHIVE_MAX_DECOMPRESSED_BYTES } from "./constants";
import type { BlobPayload } from "./preview";

export interface ArchiveReadOptions {
  maxDecompressedBytes?: number;
}

export interface ArchiveContents {
  jsonl: string;
  blobs: Map<string, Uint8Array>;
}

const BLOCK = 512;

export function writeAtifTarZst(jsonl: string, blobs: BlobPayload[] = []): Uint8Array {
  const entries: Array<{ name: string; data: Uint8Array }> = [
    { name: "atif.jsonl", data: Buffer.from(jsonl, "utf8") },
  ];
  const sorted = [...blobs].sort((a, b) => a.uri.localeCompare(b.uri));
  for (const blob of sorted) {
    entries.push({ name: blob.uri, data: blob.bytes });
  }
  const tar = writeTar(entries);
  return zstdCompressSync(tar);
}

export function readAtifTarZst(archive: Uint8Array, options: ArchiveReadOptions = {}): ArchiveContents {
  const max = options.maxDecompressedBytes ?? ATIF_ARCHIVE_MAX_DECOMPRESSED_BYTES;
  let tar: Buffer;
  try {
    tar = Buffer.from(zstdDecompressSync(archive, { maxOutputLength: max }));
  } catch (error) {
    throw new Error(`failed to decompress ATIF archive: ${String(error)}`);
  }
  if (tar.byteLength > max) {
    throw new Error(`ATIF archive exceeds decompressed size limit of ${max} bytes`);
  }
  const entries = readTar(tar);
  if (entries.length === 0) {
    throw new Error("ATIF archive is empty");
  }
  const first = entries[0]!;
  if (first.name !== "atif.jsonl") {
    throw new Error("ATIF archive first entry MUST be atif.jsonl");
  }
  const blobs = new Map<string, Uint8Array>();
  for (const entry of entries.slice(1)) {
    if (entry.name === "atif-e.jsonl") continue;
    const match = entry.name.match(/^blobs\/sha256\/([0-9a-f]{2})\/([0-9a-f]{64})$/);
    if (!match) {
      throw new Error(`unexpected ATIF archive entry: ${entry.name}`);
    }
    const hex = match[2]!;
    if (match[1] !== hex.slice(0, 2)) {
      throw new Error(`blob path prefix mismatch: ${entry.name}`);
    }
    const digest = createHash("sha256").update(entry.data).digest("hex");
    if (digest !== hex) {
      throw new Error(`blob digest mismatch for ${entry.name}`);
    }
    blobs.set(hex, entry.data);
  }
  return {
    jsonl: Buffer.from(first.data).toString("utf8"),
    blobs,
  };
}

export function hydrateAtifJsonl(
  jsonl: string,
  blobs: Map<string, Uint8Array>,
  options: ArchiveReadOptions = {},
): string {
  if (blobs.size === 0) return jsonl;
  const max = options.maxDecompressedBytes ?? ATIF_ARCHIVE_MAX_DECOMPRESSED_BYTES;
  const budget = { used: Buffer.byteLength(jsonl, "utf8"), max };
  const rawLines = jsonl.split(/\r?\n/);
  const trailing = rawLines[rawLines.length - 1] === "";
  const lines = trailing ? rawLines.slice(0, -1) : rawLines;
  const out = lines.map((line) => {
    if (line.trim() === "") return line;
    const parsed = JSON.parse(line) as unknown;
    const hydrated = JSON.stringify(hydrateValue(parsed, blobs, budget));
    budget.used += Buffer.byteLength(hydrated, "utf8");
    if (budget.used > max) {
      throw new Error(`ATIF archive hydration exceeds size limit of ${max} bytes`);
    }
    return hydrated;
  });
  return out.join("\n") + (out.length > 0 ? "\n" : "");
}

function hydrateValue(
  value: unknown,
  blobs: Map<string, Uint8Array>,
  budget: { used: number; max: number },
): unknown {
  if (Array.isArray(value)) return value.map((item) => hydrateValue(item, blobs, budget));
  if (value === null || typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;
  const modified = obj["modified_fields"];
  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(obj)) {
    next[key] = hydrateValue(child, blobs, budget);
  }
  if (modified && typeof modified === "object" && !Array.isArray(modified)) {
    for (const [field, info] of Object.entries(modified as Record<string, unknown>)) {
      const truncation = info && typeof info === "object" ? (info as Record<string, unknown>)["truncation"] : undefined;
      const blob =
        truncation && typeof truncation === "object"
          ? (truncation as Record<string, unknown>)["blob"]
          : undefined;
      if (!blob || typeof blob !== "object") continue;
      const digest = (blob as Record<string, unknown>)["digest"];
      if (typeof digest !== "string" || !digest.startsWith("urn:sha256:")) continue;
      const hex = digest.slice("urn:sha256:".length);
      const bytes = blobs.get(hex);
      if (!bytes) {
        throw new Error(`missing blob ${digest}`);
      }
      budget.used += bytes.byteLength;
      if (budget.used > budget.max) {
        throw new Error(`ATIF archive hydration exceeds size limit of ${budget.max} bytes`);
      }
      restoreField(next, field, bytes, (blob as Record<string, unknown>)["media_type"]);
    }
  }
  return next;
}

export function collectReferencedBlobs(
  jsonl: string,
  blobs: Map<string, Uint8Array>,
): BlobPayload[] {
  const found = new Map<string, BlobPayload>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const obj = value as Record<string, unknown>;
    const digest = obj["digest"];
    if (typeof digest === "string" && digest.startsWith("urn:sha256:")) {
      const hex = digest.slice("urn:sha256:".length);
      const bytes = blobs.get(hex);
      if (bytes && !found.has(hex)) {
        found.set(hex, {
          digest,
          hex,
          bytes,
          mediaType: typeof obj["media_type"] === "string" ? obj["media_type"] : "application/octet-stream",
          uri: `blobs/sha256/${hex.slice(0, 2)}/${hex}`,
        });
      }
    }
    for (const child of Object.values(obj)) visit(child);
  };
  for (const line of jsonl.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    visit(JSON.parse(line));
  }
  return [...found.values()];
}

function restoreField(
  owner: Record<string, unknown>,
  field: string,
  bytes: Uint8Array,
  mediaType: unknown,
): void {
  const text = Buffer.from(bytes).toString("utf8");
  if (field === "reasoning.text") {
    const reasoning =
      owner["reasoning"] && typeof owner["reasoning"] === "object"
        ? { ...(owner["reasoning"] as Record<string, unknown>) }
        : {};
    reasoning["text"] = text;
    owner["reasoning"] = reasoning;
    return;
  }
  if (mediaType === "application/json" || field === "arguments" || field === "data") {
    owner[field] = JSON.parse(text) as unknown;
    return;
  }
  owner[field] = text;
}

function writeTar(entries: Array<{ name: string; data: Uint8Array }>): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    assertSafeArchivePath(entry.name);
    chunks.push(tarHeader(entry.name, entry.data.byteLength));
    chunks.push(Buffer.from(entry.data));
    const pad = (BLOCK - (entry.data.byteLength % BLOCK)) % BLOCK;
    if (pad > 0) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(chunks);
}

function readTar(tar: Buffer): Array<{ name: string; data: Uint8Array }> {
  const entries: Array<{ name: string; data: Uint8Array }> = [];
  let offset = 0;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const name = tarName(header);
    assertSafeArchivePath(name);
    const typeflag = header[156] ?? 0;
    if (typeflag === 0x31 || typeflag === 0x32) {
      throw new Error(`ATIF archive rejects link entry: ${name}`);
    }
    if (typeflag === 0x33 || typeflag === 0x34 || typeflag === 0x36) {
      throw new Error(`ATIF archive rejects special file entry: ${name}`);
    }
    const size = parseOctal(header.subarray(124, 136));
    const checksum = parseOctal(header.subarray(148, 156));
    if (checksum !== tarChecksum(header)) {
      throw new Error(`invalid tar checksum for ${name}`);
    }
    offset += BLOCK;
    if (offset + size > tar.length) {
      throw new Error(`truncated tar entry: ${name}`);
    }
    const data = tar.subarray(offset, offset + size);
    offset += size + ((BLOCK - (size % BLOCK)) % BLOCK);
    if (typeflag === 0x35) {
      continue;
    }
    if (typeflag !== 0 && typeflag !== 0x30) {
      throw new Error(`unsupported tar typeflag ${typeflag} for ${name}`);
    }
    entries.push({ name, data: Uint8Array.from(data) });
  }
  return entries;
}

export function assertSafeArchivePath(name: string): void {
  if (!name || name.startsWith("/") || name.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(name)) {
    throw new Error(`ATIF archive rejects absolute path: ${name}`);
  }
  const parts = name.split(/[\\/]/);
  if (parts.some((part) => part === "..")) {
    throw new Error(`ATIF archive rejects parent path segment: ${name}`);
  }
}

function tarHeader(name: string, size: number): Buffer {
  const header = Buffer.alloc(BLOCK);
  writeString(header, 0, 100, name);
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = 0x30;
  writeString(header, 257, 6, "ustar");
  writeString(header, 263, 2, "00");
  const checksum = tarChecksum(header);
  writeOctal(header, 148, 8, checksum);
  return header;
}

function tarChecksum(header: Buffer): number {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
  }
  return sum;
}

function tarName(header: Buffer): string {
  const name = readString(header.subarray(0, 100));
  const prefix = readString(header.subarray(345, 500));
  return prefix ? `${prefix}/${name}` : name;
}

function writeString(buf: Buffer, offset: number, length: number, value: string): void {
  buf.write(value.slice(0, length), offset, length, "utf8");
}

function readString(buf: Buffer): string {
  const end = buf.indexOf(0);
  return buf.subarray(0, end === -1 ? buf.length : end).toString("utf8").trim();
}

function writeOctal(buf: Buffer, offset: number, length: number, value: number): void {
  const text = value.toString(8).padStart(length - 1, "0");
  buf.write(text.slice(-(length - 1)), offset, length - 1, "ascii");
  buf[offset + length - 1] = 0;
}

function parseOctal(buf: Buffer): number {
  const text = buf.toString("ascii").replace(/\0/g, "").trim();
  if (!text) return 0;
  const value = Number.parseInt(text, 8);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`invalid tar octal field: ${text}`);
  }
  return value;
}
