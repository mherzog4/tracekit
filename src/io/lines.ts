import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { decompressZstd } from "../adapters/zstd";

/**
 * Decode a byte stream as UTF-8 without splitting multibyte characters that
 * straddle chunk boundaries, then yield complete lines.
 */
export async function* streamUtf8Lines(
  chunks: AsyncIterable<Uint8Array>,
): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let pending = "";
  for await (const chunk of chunks) {
    pending += decoder.decode(chunk, { stream: true });
    const parts = pending.split(/\r?\n/);
    pending = parts.pop() ?? "";
    for (const line of parts) yield line;
  }
  pending += decoder.decode();
  if (pending.length > 0) yield pending;
}

export async function* streamSessionLines(path: string): AsyncGenerator<string> {
  if (path.endsWith(".zst") || path.endsWith(".gz")) {
    const buf = await readFile(path);
    const decoded = path.endsWith(".zst") ? decompressZstd(buf) : gunzipSync(buf);
    yield* streamUtf8Lines(bufferChunks(decoded));
    return;
  }
  yield* streamUtf8Lines(createReadStream(path));
}

export async function readSessionTextStreamed(path: string): Promise<string> {
  const lines: string[] = [];
  for await (const line of streamSessionLines(path)) {
    lines.push(line);
  }
  if (lines.length === 0) return "";
  return `${lines.join("\n")}\n`;
}

export async function readFirstNonEmptyLine(path: string): Promise<string | undefined> {
  for await (const line of streamSessionLines(path)) {
    if (line.trim().length > 0) return line;
  }
  return undefined;
}

async function* bufferChunks(buf: Buffer): AsyncGenerator<Uint8Array> {
  const size = 64 * 1024;
  for (let offset = 0; offset < buf.length; offset += size) {
    yield buf.subarray(offset, Math.min(offset + size, buf.length));
  }
}
