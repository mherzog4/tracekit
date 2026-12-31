import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSessionTextStreamed, streamUtf8Lines } from "../src/io/lines";

describe("UTF-8 line streaming", () => {
  test("does not split multibyte characters across chunks", async () => {
    const encoder = new TextEncoder();
    const text = "hello 世界\nnext line\n";
    const bytes = encoder.encode(text);
    const chunks = [bytes.subarray(0, 8), bytes.subarray(8)];
    const lines: string[] = [];
    for await (const line of streamUtf8Lines(chunks)) lines.push(line);
    expect(lines).toEqual(["hello 世界", "next line"]);
  });

  test("reads a session file line by line", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tracekit-lines-"));
    const path = join(dir, "sess.jsonl");
    await writeFile(path, '{"a":1}\n{"b":2}\n');
    expect(await readSessionTextStreamed(path)).toBe('{"a":1}\n{"b":2}\n');
  });
});
