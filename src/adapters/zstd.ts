import { createRequire } from "node:module";
import * as zlib from "node:zlib";

const require = createRequire(import.meta.url);

/**
 * Decompress a Zstandard frame on Node >=22 and Bun.
 *
 * Native `zlib.zstdDecompressSync` landed in Node 22.15.0. Older Node 22
 * releases and any runtime missing the API fall back to the pure-JS `fzstd`
 * decoder so `.jsonl.zst` Codex sessions stay readable.
 */
export function decompressZstd(buf: Buffer): Buffer {
  const native = (zlib as typeof zlib & { zstdDecompressSync?: (input: Buffer) => Buffer })
    .zstdDecompressSync;
  if (typeof native === "function") {
    return Buffer.from(native(buf));
  }
  const bunZstd = (globalThis as { Bun?: { zstdDecompressSync?: (input: Buffer) => Uint8Array } }).Bun
    ?.zstdDecompressSync;
  if (typeof bunZstd === "function") {
    return Buffer.from(bunZstd(buf));
  }
  const fzstd = require("fzstd") as { decompress: (input: Uint8Array) => Uint8Array };
  return Buffer.from(fzstd.decompress(buf));
}
