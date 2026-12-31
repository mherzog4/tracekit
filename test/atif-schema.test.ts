import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseClaudeCodeSession } from "../src/adapters/claude-code";
import { parseCodexSession } from "../src/adapters/codex-cli";
import { parseCursorSession } from "../src/adapters/cursor";
import { parseDevinSession } from "../src/adapters/devin";
import { parsePiSession } from "../src/adapters/pi";
import { sessionToAtifJsonl, sessionsToAtifJsonl } from "../src/atif/document";
import { ATIF_OFFICIAL_SCHEMA_PIN, validateOfficialAtifJsonl } from "../src/atif/official-schema";
import { validateAtifJsonl } from "../src/atif/validator";
import { FIXTURES, readFixture } from "./helpers";

describe("official ATIF JSON Schema", () => {
  test("pins the Harbor ATIF v2.0 schema revision", () => {
    expect(ATIF_OFFICIAL_SCHEMA_PIN.commit).toBe("19b2ecc0050fa49dcf5921daf2f50cd1877b493c");
    expect(ATIF_OFFICIAL_SCHEMA_PIN.released).toBe("2026-12-18");
  });

  test("accepts the official Harbor trajectories fixture", async () => {
    const text = await readFixture("atif", "session.atif.jsonl");
    expect(validateOfficialAtifJsonl(text)).toEqual([]);
    expect(validateAtifJsonl(text, { strict: true }).ok).toBe(true);
  });

  test("accepts TraceKit exports for all three harnesses and a multi-session document", async () => {
    const claude = parseClaudeCodeSession({
      sessionPath: join(FIXTURES, "claude-code", "sess-cc-1.jsonl"),
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
      subagents: [
        {
          path: join(FIXTURES, "claude-code", "sess-cc-1", "subagents", "agent-ag-1.jsonl"),
          text: await readFixture("claude-code", "sess-cc-1", "subagents", "agent-ag-1.jsonl"),
          metaText: await readFixture("claude-code", "sess-cc-1", "subagents", "agent-ag-1.meta.json"),
        },
      ],
    });
    const codex = parseCodexSession({
      path: join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-00-00-cx-1.jsonl"),
      text: await readFixture("codex-cli", "rollout-2026-10-30T11-00-00-cx-1.jsonl"),
    });
    const pi = parsePiSession({
      path: join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"),
      text: await readFixture("pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"),
    });
    const cursor = parseCursorSession({
      path: join(FIXTURES, "cursor", "composer-export.json"),
      text: await readFixture("cursor", "composer-export.json"),
    });
    const devin = parseDevinSession({
      path: join(FIXTURES, "devin", "sess-devin-1.json"),
      text: await readFixture("devin", "sess-devin-1.json"),
    });
    for (const session of [claude, codex, pi, cursor, devin]) {
      const jsonl = sessionToAtifJsonl(session);
      expect(validateOfficialAtifJsonl(jsonl)).toEqual([]);
      expect(validateAtifJsonl(jsonl, { strict: true }).issues).toEqual([]);
    }
    const multi = sessionsToAtifJsonl([
      { session: claude },
      { session: codex },
      { session: pi },
      { session: cursor },
      { session: devin },
    ]);
    expect(validateOfficialAtifJsonl(multi)).toEqual([]);
    expect(validateAtifJsonl(multi, { strict: true }).ok).toBe(true);
  });
});
