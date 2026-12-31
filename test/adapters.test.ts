import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseClaudeCodeSession } from "../src/adapters/claude-code";
import { joinCodexSessions, parseCodexSession } from "../src/adapters/codex-cli";
import { linkPiParentSessions, parsePiSession } from "../src/adapters/pi";
import { sessionToAtifJsonl } from "../src/atif/document";
import { sessionsFromAtifJsonl } from "../src/atif/from-atif";
import { validateAtifJsonl } from "../src/atif/validator";
import { parseJsonl } from "../src/adapters/jsonl";
import { detectContextRotPostCompaction } from "../src/detectors/context_rot_post_compaction";
import { detectSubagentOrphan } from "../src/detectors/subagent_orphan";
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

  test("detects structural compaction and ignores ordinary compact mentions", async () => {
    const session = parseClaudeCodeSession({
      sessionPath: join(FIXTURES, "claude-code", "sess-cc-compact.jsonl"),
      sessionText: await readFixture("claude-code", "sess-cc-compact.jsonl"),
    });
    const root = session.trajectories[0]!;
    const compactSteps = root.steps.filter((step) => step.compaction);
    expect(compactSteps).toHaveLength(1);
    expect(compactSteps[0]?.compaction?.tokensBefore).toBe(12000);
    expect(root.steps.some((step) => step.text.includes("make this function compact"))).toBe(true);
    expect(detectContextRotPostCompaction(session)).toEqual([]);
  });

  test("represents rewound Claude histories as fork trajectories", async () => {
    const session = parseClaudeCodeSession({
      sessionPath: join(FIXTURES, "claude-code", "sess-cc-rewind.jsonl"),
      sessionText: await readFixture("claude-code", "sess-cc-rewind.jsonl"),
    });
    expect(session.trajectories.length).toBe(2);
    const trunk = session.trajectories[0]!;
    const fork = session.trajectories.find((trajectory) => trajectory.parentReason === "fork");
    expect(trunk.steps.some((step) => step.text.includes("signup form"))).toBe(true);
    expect(trunk.steps.some((step) => step.text.includes("I'll add a login form."))).toBe(false);
    expect(fork?.steps.some((step) => step.text.includes("login form"))).toBe(true);
    expect(fork?.parentStepId).toBeGreaterThan(0);
  });

  test("maps interrupted runs, shell exit codes, and per-step models", async () => {
    const interrupted = parseClaudeCodeSession({
      sessionPath: join(FIXTURES, "claude-code", "sess-cc-interrupt.jsonl"),
      sessionText: await readFixture("claude-code", "sess-cc-interrupt.jsonl"),
    });
    expect(interrupted.trajectories[0]?.status).toBe("cancelled");
    const bash = interrupted.trajectories[0]?.steps.flatMap((step) => step.actions)[0];
    expect(bash?.exitCode).toBe(2);
    expect(bash?.errored).toBe(true);

    const switched = parseClaudeCodeSession({
      sessionPath: join(FIXTURES, "claude-code", "sess-cc-model.jsonl"),
      sessionText: await readFixture("claude-code", "sess-cc-model.jsonl"),
    });
    const models = switched.trajectories[0]!.steps.filter((step) => step.source === "agent").map((step) => step.model);
    expect(models).toEqual(["claude-sonnet-4-5", "claude-opus-4-5"]);
    const sonnet = switched.trajectories[0]!.steps.find((step) => step.model === "claude-sonnet-4-5");
    expect(sonnet?.metrics?.outputTokens).toBe(9);
  });

  test("links nested subagents to the spawning parent action", async () => {
    const session = parseClaudeCodeSession({
      sessionPath: join(FIXTURES, "claude-code", "sess-cc-nested.jsonl"),
      sessionText: await readFixture("claude-code", "sess-cc-nested.jsonl"),
      subagents: [
        {
          path: join(FIXTURES, "claude-code", "sess-cc-nested", "subagents", "agent-ag-parent.jsonl"),
          text: await readFixture("claude-code", "sess-cc-nested", "subagents", "agent-ag-parent.jsonl"),
          metaText: await readFixture("claude-code", "sess-cc-nested", "subagents", "agent-ag-parent.meta.json"),
        },
        {
          path: join(FIXTURES, "claude-code", "sess-cc-nested", "subagents", "agent-ag-child.jsonl"),
          text: await readFixture("claude-code", "sess-cc-nested", "subagents", "agent-ag-child.jsonl"),
          metaText: await readFixture("claude-code", "sess-cc-nested", "subagents", "agent-ag-child.meta.json"),
        },
      ],
    });
    const parent = session.trajectories.find((trajectory) => trajectory.trajectoryId.endsWith("/ag-parent"));
    const child = session.trajectories.find((trajectory) => trajectory.trajectoryId.endsWith("/ag-child"));
    expect(parent?.parentTrajectoryId).toBe("sess-cc-nested");
    expect(child?.parentTrajectoryId).toBe(parent?.trajectoryId);
    expect(child?.parentStepId).toBeDefined();
    expect(detectSubagentOrphan(session)).toEqual([]);
  });

  test("links legacy inline sidechain subagents", async () => {
    const session = parseClaudeCodeSession({
      sessionPath: join(FIXTURES, "claude-code", "sess-cc-inline.jsonl"),
      sessionText: await readFixture("claude-code", "sess-cc-inline.jsonl"),
    });
    const child = session.trajectories.find((trajectory) => trajectory.parentReason === "subagent");
    expect(child?.parentTrajectoryId).toBe("sess-cc-inline");
    expect(child?.steps.some((step) => step.text.includes("inline helper done"))).toBe(true);
    expect(session.trajectories[0]?.steps.some((step) => step.text.includes("inline helper done"))).toBe(false);
  });

  test("reports torn final lines separately from blank and malformed records", async () => {
    const text = await readFixture("claude-code", "sess-cc-torn.jsonl");
    const parsed = parseJsonl(text, { tolerateTornFinalLine: true });
    expect(parsed.tornFinalLine).toBe(true);
    expect(parsed.skippedBlank).toBe(1);
    expect(parsed.skippedMalformed).toBe(0);
    const session = parseClaudeCodeSession({
      sessionPath: join(FIXTURES, "claude-code", "sess-cc-torn.jsonl"),
      sessionText: text,
    });
    expect(session.diagnostics?.tornFinalLine).toBe(true);
    expect(session.diagnostics?.skippedBlank).toBe(1);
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

  test("joins Codex subagents, prefers structured exit codes, and maps aborts", async () => {
    const parent = parseCodexSession({
      path: join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-10-00-cx-parent.jsonl"),
      text: await readFixture("codex-cli", "rollout-2026-10-30T11-10-00-cx-parent.jsonl"),
    });
    const child = parseCodexSession({
      path: join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-10-00-cx-child.jsonl"),
      text: await readFixture("codex-cli", "rollout-2026-10-30T11-10-00-cx-child.jsonl"),
    });
    const joined = joinCodexSessions([parent, child]);
    expect(joined).toHaveLength(1);
    expect(joined[0]?.trajectories).toHaveLength(2);
    expect(joined[0]?.trajectories[1]?.parentTrajectoryId).toBe("cx-parent");
    expect(detectSubagentOrphan(joined[0]!)).toEqual([]);
    const tokens = joined[0]!.trajectories[0]!.steps.reduce((sum, step) => sum + (step.metrics?.inputTokens ?? 0), 0);
    expect(tokens).toBe(150);
    const listing = joined[0]!.trajectories[1]!.steps.flatMap((step) => step.actions)[0];
    expect(listing?.exitCode).toBe(0);
    expect(listing?.errored).toBe(false);

    const aborted = parseCodexSession({
      path: join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-20-00-cx-abort.jsonl"),
      text: await readFixture("codex-cli", "rollout-2026-10-30T11-20-00-cx-abort.jsonl"),
    });
    expect(aborted.trajectories[0]?.status).toBe("cancelled");
  });

  test("keeps event-only Codex turns and does not flag successful error wording", async () => {
    const session = parseCodexSession({
      path: join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-30-00-cx-mixed.jsonl"),
      text: await readFixture("codex-cli", "rollout-2026-10-30T11-30-00-cx-mixed.jsonl"),
    });
    const users = session.trajectories[0]!.steps.filter((step) => step.source === "user").map((step) => step.text);
    expect(users).toEqual(["First turn from events only", "Second turn", "Second turn"]);
    const action = session.trajectories[0]!.steps.flatMap((step) => step.actions)[0];
    expect(action?.exitCode).toBe(0);
    expect(action?.errored).toBe(false);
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
    expect(active.steps.some((step) => step.branchSummary?.summary?.includes("Abandoned path"))).toBe(true);
    expect(active.steps.some((step) => step.compaction)).toBe(false);
    const abandoned = fork!;
    const costed = abandoned.steps.find((step) => step.metrics?.costUsd === 0.0033);
    expect(costed?.metrics?.inputTokens).toBe(130);
    expect(costed?.metrics?.cacheReadTokens).toBe(20);
    expect(abandoned.parentStepsExcluded).toBe(true);
    expect(abandoned.trajectoryId).toBe("pi-sess-1#m4");
    const atif = sessionToAtifJsonl(session);
    const validated = validateAtifJsonl(atif, { strict: true });
    expect(validated.issues).toEqual([]);
    expect(validated.ok).toBe(true);
  });

  test("supports pi v2/v3 trees, nested forks, warnings, and ATIF usage round-trip", async () => {
    const v2 = parsePiSession({
      path: join(FIXTURES, "pi", "2026-10-30T12-10-00-000Z_pi-v2.jsonl"),
      text: await readFixture("pi", "2026-10-30T12-10-00-000Z_pi-v2.jsonl"),
    });
    const v2Agent = v2.trajectories[0]!.steps.find((step) => step.source === "agent");
    expect(v2Agent?.metrics?.costUsd).toBe(0);
    expect(v2Agent?.metrics?.reasoningTokens).toBe(2);
    expect(v2.trajectories[0]!.steps.some((step) => (step.metrics?.cacheReadTokens ?? 0) === 12)).toBe(true);
    const roundTrip = sessionsFromAtifJsonl(sessionToAtifJsonl(v2))[0]!;
    const restored = roundTrip.trajectories[0]!.steps.find((step) => step.source === "agent");
    expect(restored?.metrics?.costUsd).toBe(0);
    expect(restored?.metrics?.reasoningTokens).toBe(2);
    expect(restored?.metrics?.cacheReadTokens).toBe(12);

    const nested = parsePiSession({
      path: join(FIXTURES, "pi", "2026-10-30T12-20-00-000Z_pi-nested.jsonl"),
      text: await readFixture("pi", "2026-10-30T12-20-00-000Z_pi-nested.jsonl"),
    });
    expect(nested.trajectories[0]?.status).toBe("cancelled");
    const nestedFork = nested.trajectories.find((trajectory) => trajectory.trajectoryId.endsWith("#n5b"));
    const trunkFork = nested.trajectories.find((trajectory) => trajectory.trajectoryId.endsWith("#n2"));
    expect(nestedFork?.parentTrajectoryId).toBe(nested.sessionId);
    expect(trunkFork?.parentTrajectoryId).toBe(nested.sessionId);
    const nestedFromA = nested.trajectories.find((trajectory) => trajectory.trajectoryId.endsWith("#n10"));
    expect(nestedFromA?.parentTrajectoryId).toBe("pi-nested#n5b");
    expect(nestedFromA?.parentStepId).toBeGreaterThan(0);
    const appended = parsePiSession({
      path: join(FIXTURES, "pi", "2026-10-30T12-20-00-000Z_pi-nested.jsonl"),
      text:
        (await readFixture("pi", "2026-10-30T12-20-00-000Z_pi-nested.jsonl")) +
        '\n{"type":"message","id":"n9","parentId":"n1","timestamp":"2026-10-30T12:20:09.000Z","message":{"role":"user","content":"Brand new branch"}}\n',
    });
    expect(appended.trajectories.some((trajectory) => trajectory.trajectoryId === "pi-nested#n5b")).toBe(true);
    expect(nested.trajectories[0]!.steps.some((step) => step.branchSummary && !step.compaction)).toBe(true);

    const unsupported = parsePiSession({
      path: join(FIXTURES, "pi", "2026-10-30T12-40-00-000Z_pi-unsupported.jsonl"),
      text: await readFixture("pi", "2026-10-30T12-40-00-000Z_pi-unsupported.jsonl"),
    });
    expect(unsupported.diagnostics?.warnings.some((warning) => warning.includes("unsupported pi session version"))).toBe(
      true,
    );
    expect(unsupported.diagnostics?.warnings.some((warning) => warning.includes("dropped pi entry"))).toBe(true);
  });

  test("resolves cross-file pi forks when the parent session is available", async () => {
    const parent = parsePiSession({
      path: join(FIXTURES, "pi", "2026-10-30T12-30-00-000Z_pi-parent.jsonl"),
      text: await readFixture("pi", "2026-10-30T12-30-00-000Z_pi-parent.jsonl"),
    });
    const child = parsePiSession({
      path: join(FIXTURES, "pi", "2026-10-30T12-31-00-000Z_pi-forkfile.jsonl"),
      text: await readFixture("pi", "2026-10-30T12-31-00-000Z_pi-forkfile.jsonl"),
    });
    expect(child.trajectories[0]?.status).toBe("failed");
    linkPiParentSessions([parent, child]);
    expect(child.trajectories[0]?.parentTrajectoryId).toBe("pi-parent");
    expect(child.trajectories[0]?.parentReason).toBe("fork");
  });
});
