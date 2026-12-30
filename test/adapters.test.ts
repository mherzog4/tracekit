import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseClaudeCodeSession } from "../src/adapters/claude-code";
import { parseCodexSession } from "../src/adapters/codex-cli";
import { parsePiSession } from "../src/adapters/pi";
import { sessionToAtifJsonl } from "../src/atif/document";
import { validateAtifJsonl } from "../src/atif/validator";
import { parseJsonl } from "../src/adapters/jsonl";
import { FIXTURES, readFixture } from "./helpers";

describe("Claude Code adapter", () => {
  test("chains multi-line assistant blocks and attaches tool_result is_error", async () => {
    const sessionText = await readFixture("claude-code", "sess-cc-1.jsonl");
    const subText = await readFixture("claude-code", "sess-cc-1", "subagents", "agent-ag-1.jsonl");
    const metaText = await readFixture("claude-code", "sess-cc-1", "subagents", "agent-ag-1.meta.json");
    const session = parseClaudeCodeSession({
      sessionPath: join(FIXTURES, "claude-code", "sess-cc-1.jsonl"),
      sessionText,
      subagents: [
        {
          path: join(FIXTURES, "claude-code", "sess-cc-1", "subagents", "agent-ag-1.jsonl"),
          text: subText,
          metaText,
        },
      ],
    });
    expect(session.sessionId).toBe("sess-cc-1");
    expect(session.trajectories.length).toBe(2);
    const root = session.trajectories[0]!;
    const agent = root.steps.find((step) => step.source === "agent" && step.actions.length >= 2);
    expect(agent).toBeDefined();
    expect(agent?.reasoning).toContain("Check git status first.");
    expect(agent?.text).toContain("spawn a helper");
    const bash = agent?.actions.find((item) => item.actionId === "toolu_01A");
    expect(bash?.outputText).toContain("src/auth.py");
    expect(bash?.errored).toBe(false);
    const failed = root.steps.flatMap((step) => step.actions).find((item) => item.actionId === "toolu_bad");
    expect(failed?.errored).toBe(true);
    const child = session.trajectories[1]!;
    expect(child.parentReason).toBe("subagent");
    expect(child.steps.some((step) => step.text.includes("Found tests/test_auth.py"))).toBe(true);
    const atif = sessionToAtifJsonl(session);
    expect(validateAtifJsonl(atif, { strict: true }).ok).toBe(true);
  });
});

describe("Codex CLI adapter", () => {
  test("dedupes event_msg vs response_item and tolerates a torn final line", async () => {
    const text = await readFixture("codex-cli", "rollout-2026-10-30T11-00-00-cx-1.jsonl");
    const parsed = parseJsonl(text, { tolerateTornFinalLine: true });
    expect(parsed.tornFinalLine).toBe(true);
    const session = parseCodexSession({
      path: join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-00-00-cx-1.jsonl"),
      text,
    });
    expect(session.cwd).toBe("/tmp/demo-app");
    const root = session.trajectories[0]!;
    const userSteps = root.steps.filter((step) => step.source === "user");
    expect(userSteps).toHaveLength(1);
    expect(userSteps[0]?.text).toBe("Run cargo test");
    const assistantTexts = root.steps.filter((step) => step.source === "agent").map((step) => step.text);
    expect(assistantTexts.filter((text) => text.includes("All tests passed.")).length).toBe(1);
    const shell = root.steps.flatMap((step) => step.actions).find((item) => item.actionId === "call_99");
    expect(shell?.command).toBe("cargo test");
    expect(shell?.exitCode).toBe(0);
    const metrics = root.steps.find((step) => step.metrics?.inputTokens === 2000);
    expect(metrics?.metrics?.reasoningTokens).toBe(35);
    const atif = sessionToAtifJsonl(session);
    expect(validateAtifJsonl(atif, { strict: true }).ok).toBe(true);
  });

  test("keeps repeated identical Codex turns and sums later model-call tokens", () => {
    const text = [
      '{"timestamp":"2026-10-30T11:00:00Z","type":"session_meta","payload":{"id":"cx-repeat","cwd":"/tmp/demo-app","source":"cli"}}',
      '{"timestamp":"2026-10-30T11:00:01Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Run cargo test"}]}}',
      '{"timestamp":"2026-10-30T11:00:02Z","type":"response_item","payload":{"type":"function_call","name":"exec_command","arguments":"{\\"cmd\\":\\"cargo test\\"}","call_id":"call_1"}}',
      '{"timestamp":"2026-10-30T11:00:03Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":15000,"cached_input_tokens":0,"output_tokens":20,"reasoning_output_tokens":0}}}}',
      '{"timestamp":"2026-10-30T11:00:04Z","type":"response_item","payload":{"type":"function_call_output","call_id":"call_1","output":"Process exited with code 0"}}',
      '{"timestamp":"2026-10-30T11:00:05Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Tests passed."}]}}',
      '{"timestamp":"2026-10-30T11:00:06Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":10000,"cached_input_tokens":0,"output_tokens":10,"reasoning_output_tokens":0}}}}',
      '{"timestamp":"2026-10-30T11:00:07Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Run cargo test"}]}}',
      '{"timestamp":"2026-10-30T11:00:08Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Tests passed."}]}}',
    ].join("\n");
    const session = parseCodexSession({ path: "repeat.jsonl", text });
    const root = session.trajectories[0]!;
    expect(root.steps.filter((step) => step.source === "user")).toHaveLength(2);
    const tokens = root.steps.reduce((sum, step) => sum + (step.metrics?.inputTokens ?? 0), 0);
    expect(tokens).toBe(25000);
  });
});

describe("pi adapter", () => {
  test("maps forked trees, branch_summary, and usage tokens/cost", async () => {
    const text = await readFixture("pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl");
    const session = parsePiSession({
      path: join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"),
      text,
    });
    expect(session.sessionId).toBe("pi-sess-1");
    expect(session.trajectories.length).toBe(2);
    const fork = session.trajectories.find((trajectory) => trajectory.parentReason === "fork");
    expect(fork).toBeDefined();
    const active = session.trajectories[0]!;
    expect(active.steps.some((step) => step.compaction?.summary?.includes("Abandoned path"))).toBe(true);
    const abandoned = fork!;
    const costed = abandoned.steps.find((step) => step.metrics?.costUsd === 0.0033);
    expect(costed?.metrics?.inputTokens).toBe(130);
    expect(costed?.metrics?.cacheReadTokens).toBe(20);
    const atif = sessionToAtifJsonl(session);
    const validated = validateAtifJsonl(atif, { strict: true });
    expect(validated.issues).toEqual([]);
    expect(validated.ok).toBe(true);
  });
});
