import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSessions } from "../src/adapters/discover";
import { sessionsFromAtifJsonl } from "../src/atif/from-atif";
import { sessionsToAtifJsonl } from "../src/atif/document";
import { validateAtifJsonl } from "../src/atif/validator";
import { readStore, writeStore } from "../src/store/store";
import { parseClaudeCodeSession } from "../src/adapters/claude-code";
import { readFixture } from "./helpers";

describe("review fixes", () => {
  test("multi-session ATIF export is a single valid document", async () => {
    const claude = parseClaudeCodeSession({
      sessionPath: "sess.jsonl",
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
    });
    const other = { ...claude, sessionId: "sess-cc-2", trajectories: claude.trajectories.map((trajectory) => ({ ...trajectory, sessionId: "sess-cc-2", trajectoryId: `${trajectory.trajectoryId}-2` })) };
    const jsonl = sessionsToAtifJsonl([{ session: claude }, { session: other }]);
    const validated = validateAtifJsonl(jsonl, { strict: true });
    expect(validated.issues).toEqual([]);
    expect(sessionsFromAtifJsonl(jsonl)).toHaveLength(2);
  });

  test("consolidates ATIF events documents for report and export", () => {
    const events = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"events"}}',
      '{"type":"event","trajectory_id":"t1","event":{"event_id":"e1","timestamp":"2026-10-30T10:00:00Z","step":{"source":"user","content":[{"text":"hi"}]}}}',
    ].join("\n");
    const sessions = sessionsFromAtifJsonl(events);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.trajectories[0]?.steps[0]?.text).toBe("hi");
    expect(sessions[0]?.harness).toBe("unknown");
  });

  test("discovers Claude transcripts from a project directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "tracekit-discover-"));
    const project = join(root, "projects", "-tmp-demo");
    await mkdir(project, { recursive: true });
    await writeFile(join(project, "sess.jsonl"), await readFixture("claude-code", "sess-cc-1.jsonl"));
    const found = await discoverSessions({ paths: [project] });
    expect(found).toHaveLength(1);
    expect(found[0]?.harness).toBe("claude-code");
  });

  test("rejects store index paths that escape the store directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tracekit-store-"));
    await writeFile(
      join(dir, "index.json"),
      JSON.stringify({
        version: 1,
        updated_at: new Date().toISOString(),
        sessions: [{ session_id: "x", harness: "pi", source_path: "x", file: "../outside.atif.jsonl" }],
      }),
    );
    await expect(readStore(dir)).rejects.toThrow(/escapes store directory/);
  });

  test("writes private store permissions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tracekit-store-"));
    const session = parseClaudeCodeSession({
      sessionPath: "sess.jsonl",
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
    });
    const { sessionToAtifJsonl } = await import("../src/atif/document");
    await writeStore(dir, [session], new Map([[session.sessionId, sessionToAtifJsonl(session)]]));
    const { stat } = await import("node:fs/promises");
    const mode = (await stat(join(dir, "sessions", "sess-cc-1.atif.jsonl"))).mode & 0o777;
    expect(mode).toBe(0o600);
  });
});
