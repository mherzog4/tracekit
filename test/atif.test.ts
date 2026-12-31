import { describe, expect, test } from "bun:test";
import { parseCursorSession } from "../src/adapters/cursor";
import { parseDevinSession } from "../src/adapters/devin";
import { inferCanonical, parseMcpName } from "../src/atif/canonical";
import { consolidateEventsJsonl } from "../src/atif/consolidate";
import { sessionToAtifJsonl, sessionsToAtifJsonl } from "../src/atif/document";
import { sessionsFromAtifJsonl } from "../src/atif/from-atif";
import { applyAtifPreviews, utf8ByteLength } from "../src/atif/preview";
import { readAtifTarZst, writeAtifTarZst } from "../src/atif/archive";
import { validateAtifJsonl } from "../src/atif/validator";
import { ATIF_INLINE_PREVIEW_BYTES } from "../src/atif/constants";
import { readFixture } from "./helpers";

describe("ATIF v2.0 validator", () => {
  test("accepts the official session.atif.jsonl fixture", async () => {
    const text = await readFixture("atif", "session.atif.jsonl");
    const result = validateAtifJsonl(text, { strict: true });
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.documentType).toBe("trajectories");
  });

  test("rejects a missing header", () => {
    const result = validateAtifJsonl('{"type":"session","session_id":"s","session":{}}\n');
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === "header")).toBe(true);
  });

  test("rejects non-contiguous steps", () => {
    const text = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
      '{"type":"trajectory","trajectory_id":"t1","trajectory":{"agent":{"name":"demo"},"step_count":2,"first_step_id":1}}',
      '{"type":"step","trajectory_id":"t1","step":{"step_id":1,"source":"user","content":[{"type":"text","text":"hi"}]}}',
      '{"type":"step","trajectory_id":"t1","step":{"step_id":3,"source":"agent","content":[{"type":"text","text":"yo"}]}}',
    ].join("\n");
    const result = validateAtifJsonl(text, { strict: true });
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === "step_order")).toBe(true);
  });

  test("rejects cache tokens that violate inclusive accounting", () => {
    const text = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
      '{"type":"trajectory","trajectory_id":"t1","trajectory":{"agent":{"name":"demo"},"step_count":1,"first_step_id":1}}',
      '{"type":"step","trajectory_id":"t1","step":{"step_id":1,"source":"agent","content":[{"type":"text","text":"hi"}],"metrics":{"input_tokens":10,"cache_read_tokens":20}}}',
    ].join("\n");
    const result = validateAtifJsonl(text, { strict: true });
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === "token_invariant")).toBe(true);
  });
});

describe("ATIF round-trip and canonical overlays", () => {
  test("round-trips the official Harbor trajectories fixture", async () => {
    const text = await readFixture("atif", "session.atif.jsonl");
    const sessions = sessionsFromAtifJsonl(text, "session.atif.jsonl");
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.harness).toBe("claude-code");
    const exported = sessionsToAtifJsonl(sessions.map((session) => ({ session })));
    const validated = validateAtifJsonl(exported, { strict: true });
    expect(validated.issues).toEqual([]);
    expect(exported).toContain("com.example.annotation");
    expect(exported).toContain("toolu_01");
    expect(exported).toContain('"end_time":"2026-10-30T18:00:04Z"');
    expect(exported).toContain("traj-1#retry-1");
    expect(exported).toContain('"final_metrics"');
    const sessionLine = exported.split("\n").find((line) => line.includes('"type":"session"'));
    expect(sessionLine).toContain("final_metrics");
  });

  test("labels unrecognized harnesses as unknown", () => {
    const text = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
      '{"type":"trajectory","trajectory_id":"t1","trajectory":{"agent":{"name":"terminus-2"},"step_count":1,"first_step_id":1}}',
      '{"type":"step","trajectory_id":"t1","step":{"step_id":1,"source":"user","content":[{"type":"text","text":"hi"}]}}',
    ].join("\n");
    const sessions = sessionsFromAtifJsonl(text);
    expect(sessions[0]?.harness).toBe("unknown");
  });

  test("round-trips Cursor and Devin adapter sessions through ATIF v2.0", async () => {
    const cursor = parseCursorSession({
      path: "composer-export.json",
      text: await readFixture("cursor", "composer-export.json"),
    });
    const devin = parseDevinSession({
      path: "sess-devin-1.json",
      text: await readFixture("devin", "sess-devin-1.json"),
    });
    for (const session of [cursor, devin]) {
      const exported = sessionToAtifJsonl(session);
      expect(validateAtifJsonl(exported, { strict: true }).issues).toEqual([]);
      const restored = sessionsFromAtifJsonl(exported)[0]!;
      expect(restored.harness).toBe(session.harness);
      expect(restored.trajectories[0]?.steps.length).toBe(session.trajectories[0]?.steps.length);
    }
  });

  test("covers array shell commands, multi-file patches, NotebookEdit, and MCP provenance", () => {
    const shell = inferCanonical("exec_command", { command: ["bash", "-lc", "cargo test"] });
    expect(shell?.shell_command?.command).toBe("cargo test");
    const objectShell = inferCanonical("local_shell_call", { command: { cmd: ["ls", "-la"] } });
    expect(objectShell?.shell_command?.command).toBe("ls -la");
    const patch = inferCanonical("apply_patch", {
      input: ["*** Begin Patch", "*** Update File: a.ts", "*** Add File: b.ts", "*** End Patch"].join("\n"),
    });
    expect(patch?.type).toBe("multi");
    expect(patch?.multi?.actions).toHaveLength(2);
    const notebook = inferCanonical("NotebookEdit", { notebook_path: "nb.ipynb", new_source: "print(1)" });
    expect(notebook?.file_write?.path).toBe("nb.ipynb");
    const mcp = parseMcpName("mcp__github__get_issue__comments");
    expect(mcp).toEqual({ server_name: "github", tool_name: "get_issue__comments" });
    const cursorShell = inferCanonical("run_terminal_cmd", { command: "pytest tests/test_auth.py" });
    expect(cursorShell?.type).toBe("shell_command");
    const cursorEdit = inferCanonical("StrReplace", { path: "src/auth.ts" });
    expect(cursorEdit?.file_write?.path).toBe("src/auth.ts");
    const cursorRead = inferCanonical("Read", { target_file: "src/auth.ts" });
    expect(cursorRead?.file_read?.path).toBe("src/auth.ts");
    const devinExec = inferCanonical("exec", { command: "ls /tmp/demo-app" });
    expect(devinExec?.shell_command?.command).toBe("ls /tmp/demo-app");
    const deleted = inferCanonical("Delete", { path: "tmp/old.ts" });
    expect(deleted?.file_delete?.path).toBe("tmp/old.ts");
    const overlay = inferCanonical("mcp__filesystem__read_file", { path: "README.md" });
    expect(overlay?.type).toBe("file_read");
    expect(overlay?.mcp).toEqual({ server_name: "filesystem", tool_name: "read_file" });
    const moved = inferCanonical("apply_patch", {
      input: ["*** Begin Patch", "*** Update File: old.ts", "*** Move to: new.ts", "*** End Patch"].join("\n"),
    });
    expect(moved?.file_move).toEqual({ source: "old.ts", destination: "new.ts" });
  });
});

describe("ATIF events consolidation", () => {
  test("consolidates the official Harbor events fixture", async () => {
    const events = await readFixture("atif", "session.atif-e.jsonl");
    const consolidated = consolidateEventsJsonl(events, "2026-10-30T18:00:07Z");
    const validated = validateAtifJsonl(consolidated, { strict: true });
    expect(validated.issues).toEqual([]);
    expect(consolidated).toContain("traj-1#retry-1");
    expect(consolidated).toContain("com.example.annotation");
    expect(consolidated).toContain("1 passed in 0.12s");
    const sessions = sessionsFromAtifJsonl(events);
    expect(sessions[0]?.trajectories.length).toBeGreaterThanOrEqual(2);
  });

  test("keeps displaced tool results, nested canonical types, and response metrics", () => {
    const rewind = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"events"}}',
      '{"type":"event","trajectory_id":"t1","event":{"event_id":"e1","timestamp":"2026-10-30T18:00:01Z","step":{"source":"user","content":[{"text":"go"}]}}}',
      '{"type":"event","trajectory_id":"t1","event":{"event_id":"e2","timestamp":"2026-10-30T18:00:02Z","response_id":"r1","step":{"source":"agent","content":[{"action_id":"call_1"}],"actions":[{"action_id":"call_1","name":"Bash","arguments":{"command":"echo a"}}],"stop_reason":"tools"}}}',
      '{"type":"event","trajectory_id":"t1","event":{"event_id":"e3","timestamp":"2026-10-30T18:00:03Z","action":{"action_id":"call_1","output":[{"text":"result-a"}]}}}',
      '{"type":"event","trajectory_id":"t1","event":{"event_id":"e4","branch":{"after_event_id":"e2","reason":"retry"},"timestamp":"2026-10-30T18:00:04Z","action":{"action_id":"call_1","output":[{"text":"result-b"}]}}}',
    ].join("\n");
    const consolidated = consolidateEventsJsonl(rewind, "2026-10-30T18:00:05Z");
    expect(validateAtifJsonl(consolidated, { strict: true }).issues).toEqual([]);
    expect(consolidated).toContain("result-a");
    expect(consolidated).toContain("result-b");

    const nested = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"events"}}',
      '{"type":"event","trajectory_id":"t1","event":{"event_id":"e1","timestamp":"2026-10-30T18:00:01Z","trajectory":{"agent":{"name":"demo"}}}}',
      '{"type":"event","trajectory_id":"t1","event":{"event_id":"e2","timestamp":"2026-10-30T18:00:02Z","step":{"source":"agent","actions":[{"action_id":"m1","name":"multi","canonical":{"type":"multi","multi":{"actions":[{"file_read":{"path":"README.md"}}]}}}],"stop_reason":"tools"}}}',
    ].join("\n");
    const nestedOut = consolidateEventsJsonl(nested, "2026-10-30T18:00:03Z");
    expect(validateAtifJsonl(nestedOut, { strict: true }).issues).toEqual([]);
    expect(nestedOut).toContain('"type":"file_read"');

    const metrics = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"events"}}',
      '{"type":"event","trajectory_id":"t1","event":{"event_id":"e1","timestamp":"2026-10-30T18:00:01Z","step":{"source":"user","content":[{"text":"go"}]}}}',
      '{"type":"event","trajectory_id":"t1","event":{"event_id":"e2","timestamp":"2026-10-30T18:00:02Z","response_id":"r1","step":{"source":"agent","metrics":{"input_tokens":40,"output_tokens":0}}}}',
      '{"type":"event","trajectory_id":"t1","event":{"event_id":"e3","timestamp":"2026-10-30T18:00:03Z","response_id":"r1","step":{"source":"agent","content":[{"text":"done"}],"stop_reason":"completed"}}}',
    ].join("\n");
    const metricsOut = consolidateEventsJsonl(metrics, "2026-10-30T18:00:04Z");
    expect(validateAtifJsonl(metricsOut, { strict: true }).issues).toEqual([]);
    const agent = metricsOut
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line))
      .find((row) => row.type === "step" && row.step.source === "agent");
    expect(agent.step.metrics.input_tokens).toBe(40);
    expect(agent.step.content[0].text).toBe("done");
  });
});

describe("ATIF previews and archives", () => {
  test("truncates at 16 KiB boundaries including multibyte text", () => {
    const under = "a".repeat(ATIF_INLINE_PREVIEW_BYTES - 1);
    const exact = "a".repeat(ATIF_INLINE_PREVIEW_BYTES);
    const over = `${"a".repeat(ATIF_INLINE_PREVIEW_BYTES - 1)}😀`;
    expect(utf8ByteLength(over)).toBe(ATIF_INLINE_PREVIEW_BYTES + 3);
    for (const [text, truncated] of [
      [under, false],
      [exact, false],
      [over, true],
    ] as const) {
      const jsonl = stepJsonl(text);
      const preview = applyAtifPreviews(jsonl);
      const line = preview.jsonl.split("\n").find((item) => item.includes('"type":"step"'))!;
      const parsed = JSON.parse(line) as { step: { content: Array<{ text: string; modified_fields?: unknown }> } };
      const part = parsed.step.content[0]!;
      if (truncated) {
        expect(utf8ByteLength(part.text)).toBeLessThanOrEqual(ATIF_INLINE_PREVIEW_BYTES);
        expect(part.modified_fields).toBeDefined();
        expect(part.text.includes("\uFFFD")).toBe(false);
      } else {
        expect(part.text).toBe(text);
        expect(part.modified_fields).toBeUndefined();
      }
    }
  });

  test("round-trips a blob archive and hydrates previews", () => {
    const text = "secret-output-" + "z".repeat(ATIF_INLINE_PREVIEW_BYTES);
    const preview = applyAtifPreviews(stepJsonl(text), { archiveBlobs: true });
    expect(preview.blobs.length).toBe(1);
    const archive = writeAtifTarZst(preview.jsonl, preview.blobs);
    const read = readAtifTarZst(archive);
    expect(read.jsonl.startsWith('{"type":"meta"')).toBe(true);
    expect(read.blobs.size).toBe(1);
  });

  test("redacts secrets before truncation and blob offload", async () => {
    const { redactJsonl } = await import("../src/redact/redact");
    const secret = "sk-abcdefghijklmnopqrstuvwxyz";
    const text = `${secret} ${"z".repeat(ATIF_INLINE_PREVIEW_BYTES)} /home/alice/project`;
    const redacted = redactJsonl(stepJsonl(text)).text;
    const preview = applyAtifPreviews(redacted, { archiveBlobs: true });
    expect(preview.jsonl).not.toContain(secret);
    expect(preview.jsonl).not.toContain("/home/alice/");
    for (const blob of preview.blobs) {
      const body = Buffer.from(blob.bytes).toString("utf8");
      expect(body).not.toContain(secret);
      expect(body).not.toContain("/home/alice/");
      expect(body).toContain("[REDACTED_API_KEY]");
    }
  });

  test("re-exports archive media blobs referenced by content sources", async () => {
    const { createHash } = await import("node:crypto");
    const { collectReferencedBlobs, readAtifTarZst, writeAtifTarZst } = await import("../src/atif/archive");
    const image = Buffer.from("fake-png-bytes");
    const hex = createHash("sha256").update(image).digest("hex");
    const jsonl = [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
      '{"type":"trajectory","trajectory_id":"t1","trajectory":{"agent":{"name":"demo"},"step_count":1,"first_step_id":1}}',
      JSON.stringify({
        type: "step",
        trajectory_id: "t1",
        step: {
          step_id: 1,
          source: "user",
          content: [{ type: "image", source: { digest: `urn:sha256:${hex}`, media_type: "image/png" } }],
        },
      }),
    ].join("\n") + "\n";
    const archive = writeAtifTarZst(jsonl, [
      {
        digest: `urn:sha256:${hex}`,
        hex,
        bytes: image,
        mediaType: "image/png",
        uri: `blobs/sha256/${hex.slice(0, 2)}/${hex}`,
      },
    ]);
    const read = readAtifTarZst(archive);
    const carried = collectReferencedBlobs(read.jsonl, read.blobs);
    expect(carried).toHaveLength(1);
    expect(Buffer.from(carried[0]!.bytes).equals(image)).toBe(true);
  });

  test("rejects unsafe archive paths and digest mismatches", () => {
    const preview = applyAtifPreviews(stepJsonl("ok"), { archiveBlobs: true });
    const archive = writeAtifTarZst(preview.jsonl, preview.blobs);
    expect(() => readAtifTarZst(archive, { maxDecompressedBytes: 16 })).toThrow();
    const tar = writeAtifTarZst(preview.jsonl, [
      {
        digest: "urn:sha256:" + "ab".repeat(32),
        hex: "ab".repeat(32),
        bytes: Buffer.from("nope"),
        mediaType: "text/plain",
        uri: "blobs/sha256/ab/" + "ab".repeat(32),
      },
    ]);
    expect(() => readAtifTarZst(tar)).toThrow(/digest mismatch/);
  });
});

function stepJsonl(text: string): string {
  return (
    [
      '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}',
      '{"type":"trajectory","trajectory_id":"t1","trajectory":{"agent":{"name":"demo"},"step_count":1,"first_step_id":1}}',
      JSON.stringify({
        type: "step",
        trajectory_id: "t1",
        step: { step_id: 1, source: "agent", content: [{ type: "text", text }] },
      }),
    ].join("\n") + "\n"
  );
}
