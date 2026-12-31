import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseClaudeCodeSession } from "../src/adapters/claude-code";
import { sessionToAtifJsonl } from "../src/atif/document";
import { readStore, storeFileName, writeStore } from "../src/store/store";
import { readFixture } from "./helpers";

describe("store", () => {
  test("filename collisions between distinct session IDs cannot overwrite data", async () => {
    expect(storeFileName("a/b")).not.toBe(storeFileName("a_b"));
    const dir = await mkdtemp(join(tmpdir(), "tracekit-store-"));
    const text = await readFixture("claude-code", "sess-cc-1.jsonl");
    const first = parseClaudeCodeSession({ sessionPath: "a.jsonl", sessionText: text });
    const second = parseClaudeCodeSession({ sessionPath: "b.jsonl", sessionText: text });
    first.sessionId = "a/b";
    second.sessionId = "a_b";
    await writeStore(
      dir,
      [first, second],
      new Map([
        [first.sessionId, sessionToAtifJsonl(first)],
        [second.sessionId, sessionToAtifJsonl(second)],
      ]),
    );
    const sessions = await readStore(dir);
    expect(sessions.map((session) => session.sessionId).sort()).toEqual(["a/b", "a_b"]);
    const index = JSON.parse(await readFile(join(dir, "index.json"), "utf8")) as {
      sessions: Array<{ file: string }>;
    };
    expect(new Set(index.sessions.map((entry) => entry.file)).size).toBe(2);
  });

  test("corrupt index is reported instead of scanning leftover session files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tracekit-store-"));
    await mkdir(join(dir, "sessions"), { recursive: true });
    await writeFile(join(dir, "index.json"), "{not-json");
    await writeFile(join(dir, "sessions", "stale.atif.jsonl"), "stale");
    await expect(readStore(dir)).rejects.toThrow(/corrupt/);
  });

  test("interrupted writes leave the previous index intact", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tracekit-store-"));
    const session = parseClaudeCodeSession({
      sessionPath: "sess.jsonl",
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
    });
    await writeStore(dir, [session], new Map([[session.sessionId, sessionToAtifJsonl(session)]]));
    await writeFile(join(dir, "index.json.tmp"), "{partial");
    const sessions = await readStore(dir);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.sessionId).toBe("sess-cc-1");
  });

  test("stale store locks are reclaimed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tracekit-store-"));
    await writeFile(join(dir, "index.lock"), "999999\n");
    const session = parseClaudeCodeSession({
      sessionPath: "sess.jsonl",
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
    });
    await writeStore(dir, [session], new Map([[session.sessionId, sessionToAtifJsonl(session)]]));
    const sessions = await readStore(dir);
    expect(sessions).toHaveLength(1);
  });

  test("merge keeps previously stored harnesses", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tracekit-store-"));
    const claude = parseClaudeCodeSession({
      sessionPath: "sess.jsonl",
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
    });
    await writeStore(dir, [claude], new Map([[claude.sessionId, sessionToAtifJsonl(claude)]]));
    const other = { ...claude, sessionId: "sess-cc-2", harness: "pi" as const };
    await writeStore(dir, [other], new Map([[other.sessionId, sessionToAtifJsonl(other)]]), { merge: true });
    const sessions = await readStore(dir);
    expect(sessions.map((session) => session.sessionId).sort()).toEqual(["sess-cc-1", "sess-cc-2"]);
  });
});
