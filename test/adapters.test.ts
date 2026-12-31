import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSessionsDetailed } from "../src/adapters/discover";
import { runIngest } from "../src/ingest/pipeline";
import { parseClaudeCodeSession } from "../src/adapters/claude-code";
import { joinCodexSessions, parseCodexSession } from "../src/adapters/codex-cli";
import { parseCursorSession } from "../src/adapters/cursor";
import { parseDevinSession } from "../src/adapters/devin";
import { discoverSessions } from "../src/adapters/discover";
import { loadOpencodeSession } from "../src/adapters/opencode";
import { HARNESS_NAMES } from "../src/adapters/registry";
import { linkPiParentSessions, parsePiSession } from "../src/adapters/pi";
import { deleteOpencodeV2Session, writeOpencodeV1Db, writeOpencodeV2Db } from "./opencode-db";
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

  test("ignores progress leaves, resumed status, and rewound subagent parents", () => {
    const progress = parseClaudeCodeSession({
      sessionPath: "progress.jsonl",
      sessionText: [
        '{"parentUuid":null,"uuid":"p-1","type":"user","timestamp":"2026-10-30T10:00:00Z","sessionId":"sess-progress","message":{"role":"user","content":"Run ls"}}',
        '{"parentUuid":"p-1","uuid":"p-2","type":"assistant","timestamp":"2026-10-30T10:00:01Z","sessionId":"sess-progress","message":{"id":"msg_p","model":"claude-sonnet-4-5","role":"assistant","content":[{"type":"tool_use","id":"toolu_ls","name":"Bash","input":{"command":"ls"}}],"stop_reason":"tool_use","usage":{"input_tokens":4,"output_tokens":3,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}',
        '{"parentUuid":"p-2","uuid":"p-3","type":"progress","timestamp":"2026-10-30T10:00:02Z","sessionId":"sess-progress","data":{"type":"bash_progress"}}',
        '{"parentUuid":"p-2","uuid":"p-4","type":"user","timestamp":"2026-10-30T10:00:03Z","sessionId":"sess-progress","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_ls","content":"ok","is_error":false}]}}',
        '{"parentUuid":"p-4","uuid":"p-5","type":"assistant","timestamp":"2026-10-30T10:00:04Z","sessionId":"sess-progress","message":{"id":"msg_p2","model":"claude-sonnet-4-5","role":"assistant","content":[{"type":"text","text":"Listed."}],"stop_reason":"end_turn","usage":{"input_tokens":5,"output_tokens":2,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}',
      ].join("\n"),
    });
    expect(progress.trajectories).toHaveLength(1);

    const resumed = parseClaudeCodeSession({
      sessionPath: "resume.jsonl",
      sessionText: [
        '{"parentUuid":null,"uuid":"r-1","type":"user","timestamp":"2026-10-30T10:00:00Z","sessionId":"sess-resume","message":{"role":"user","content":"Start"}}',
        '{"parentUuid":"r-1","uuid":"r-2","type":"user","timestamp":"2026-10-30T10:00:01Z","sessionId":"sess-resume","message":{"role":"user","content":"[Request interrupted by user]"}}',
        '{"parentUuid":"r-2","uuid":"r-3","type":"user","timestamp":"2026-10-30T10:00:02Z","sessionId":"sess-resume","message":{"role":"user","content":"Try again"}}',
        '{"parentUuid":"r-3","uuid":"r-4","type":"assistant","timestamp":"2026-10-30T10:00:03Z","sessionId":"sess-resume","message":{"id":"msg_r","model":"claude-sonnet-4-5","role":"assistant","content":[{"type":"text","text":"Done."}],"stop_reason":"end_turn","usage":{"input_tokens":4,"output_tokens":2,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}',
      ].join("\n"),
    });
    expect(resumed.trajectories[0]?.status).toBe("completed");

    const rewound = parseClaudeCodeSession({
      sessionPath: "rewind-sub.jsonl",
      sessionText: [
        '{"parentUuid":null,"uuid":"w-1","type":"user","timestamp":"2026-10-30T10:00:00Z","sessionId":"sess-rewind-sub","message":{"role":"user","content":"Delegate"}}',
        '{"parentUuid":"w-1","uuid":"w-2","type":"assistant","timestamp":"2026-10-30T10:00:01Z","sessionId":"sess-rewind-sub","message":{"id":"msg_w","model":"claude-sonnet-4-5","role":"assistant","content":[{"type":"tool_use","id":"toolu_spawn","name":"Task","input":{"prompt":"help"}}],"stop_reason":"tool_use","usage":{"input_tokens":4,"output_tokens":3,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}',
        '{"parentUuid":"w-2","uuid":"w-3","type":"user","timestamp":"2026-10-30T10:00:02Z","sessionId":"sess-rewind-sub","toolUseResult":{"agentId":"ag-rewind"},"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_spawn","content":"done","is_error":false}]}}',
        '{"parentUuid":"w-1","uuid":"w-4","type":"user","timestamp":"2026-10-30T10:00:03Z","sessionId":"sess-rewind-sub","message":{"role":"user","content":"Never mind, continue without a helper"}}',
        '{"parentUuid":"w-4","uuid":"w-5","type":"assistant","timestamp":"2026-10-30T10:00:04Z","sessionId":"sess-rewind-sub","message":{"id":"msg_w2","model":"claude-sonnet-4-5","role":"assistant","content":[{"type":"text","text":"Continuing."}],"stop_reason":"end_turn","usage":{"input_tokens":5,"output_tokens":2,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}',
      ].join("\n"),
      subagents: [
        {
          path: "agent-ag-rewind.jsonl",
          text: '{"parentUuid":null,"uuid":"s-1","type":"user","timestamp":"2026-10-30T10:00:01Z","sessionId":"sess-rewind-sub","message":{"role":"user","content":"help"}}\n{"parentUuid":"s-1","uuid":"s-2","type":"assistant","timestamp":"2026-10-30T10:00:02Z","sessionId":"sess-rewind-sub","message":{"id":"msg_s","model":"claude-sonnet-4-5","role":"assistant","content":[{"type":"text","text":"helped"}],"stop_reason":"end_turn","usage":{"input_tokens":2,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}',
          metaText: '{"toolUseId":"toolu_spawn"}',
        },
      ],
    });
    const child = rewound.trajectories.find((trajectory) => trajectory.parentReason === "subagent");
    const owner = rewound.trajectories.find((trajectory) => trajectory.trajectoryId === child?.parentTrajectoryId);
    expect(owner?.parentReason).toBe("fork");
    expect(child?.parentStepId).toBeDefined();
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

  test("keeps event-only Codex prompts before later tool calls", async () => {
    const aborted = parseCodexSession({
      path: join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-20-00-cx-abort.jsonl"),
      text: await readFixture("codex-cli", "rollout-2026-10-30T11-20-00-cx-abort.jsonl"),
    });
    expect(aborted.trajectories[0]?.steps.map((step) => step.source)).toEqual(["user", "agent"]);
    expect(aborted.trajectories[0]?.steps[0]?.text).toBe("Run the long job");

    const child = parseCodexSession({
      path: join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-10-00-cx-child.jsonl"),
      text: await readFixture("codex-cli", "rollout-2026-10-30T11-10-00-cx-child.jsonl"),
    });
    expect(child.trajectories[0]?.steps[0]?.text).toBe("Find the auth test");
    expect(child.trajectories[0]?.steps.at(-1)?.text).toContain("Found tests/test_auth.py");
    expect(child.trajectories[0]?.steps.at(-1)?.text).not.toContain("Find the auth test");
  });

  test("joins Codex subagents that omit session_id but keep parent_thread_id", async () => {
    const parent = parseCodexSession({
      path: "parent.jsonl",
      text: await readFixture("codex-cli", "rollout-2026-10-30T11-10-00-cx-parent.jsonl"),
    });
    const childText = (await readFixture("codex-cli", "rollout-2026-10-30T11-10-00-cx-child.jsonl")).replace(
      '"session_id":"cx-parent",',
      "",
    );
    const child = parseCodexSession({ path: "child.jsonl", text: childText });
    const joined = joinCodexSessions([parent, child]);
    expect(joined).toHaveLength(1);
    expect(joined[0]?.trajectories).toHaveLength(2);
    expect(detectSubagentOrphan(joined[0]!)).toEqual([]);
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

  test("maps pi fork points through tool results and resets status after a later success", () => {
    const text = [
      '{"type":"session","version":3,"id":"pi-fork-tool","timestamp":"2026-10-30T12:50:00.000Z","cwd":"/tmp/demo-app"}',
      '{"type":"message","id":"t1","parentId":null,"timestamp":"2026-10-30T12:50:01.000Z","message":{"role":"user","content":"Start"}}',
      '{"type":"message","id":"t2","parentId":"t1","timestamp":"2026-10-30T12:50:02.000Z","message":{"role":"assistant","content":[{"type":"toolCall","id":"call_t","name":"bash","arguments":{"command":"ls"}}],"model":"claude-sonnet-4-5","stopReason":"toolUse"}}',
      '{"type":"message","id":"t3","parentId":"t2","timestamp":"2026-10-30T12:50:03.000Z","message":{"role":"toolResult","toolCallId":"call_t","content":[{"type":"text","text":"ok"}],"isError":false}}',
      '{"type":"message","id":"t4","parentId":"t3","timestamp":"2026-10-30T12:50:04.000Z","message":{"role":"user","content":"Continue A"}}',
      '{"type":"message","id":"t5","parentId":"t4","timestamp":"2026-10-30T12:50:05.000Z","message":{"role":"assistant","content":[{"type":"text","text":"A"}],"stopReason":"stop"}}',
      '{"type":"message","id":"t6","parentId":"t3","timestamp":"2026-10-30T12:50:06.000Z","message":{"role":"user","content":"Try B"}}',
      '{"type":"message","id":"t7","parentId":"t6","timestamp":"2026-10-30T12:50:07.000Z","message":{"role":"assistant","content":[{"type":"text","text":"B"}],"stopReason":"aborted"}}',
      '{"type":"message","id":"t8","parentId":"t7","timestamp":"2026-10-30T12:50:08.000Z","message":{"role":"user","content":"Try again"}}',
      '{"type":"message","id":"t9","parentId":"t8","timestamp":"2026-10-30T12:50:09.000Z","message":{"role":"assistant","content":[{"type":"text","text":"Recovered"}],"stopReason":"stop"}}',
    ].join("\n");
    const session = parsePiSession({ path: "fork-tool.jsonl", text });
    expect(session.trajectories[0]?.status).toBe("completed");
    const fork = session.trajectories.find((trajectory) => trajectory.trajectoryId.endsWith("#t5"));
    const toolStep = session.trajectories[0]!.steps.find((step) => step.actions.some((action) => action.actionId === "call_t"));
    expect(fork?.parentStepId).toBe(toolStep?.stepId);
  });
});

describe("Cursor adapter", () => {
  test("maps agent transcript JSONL, Task subagents, and canonical tools", async () => {
    const session = parseCursorSession({
      path: join(FIXTURES, "cursor", "sess-cursor-1.jsonl"),
      text: await readFixture("cursor", "sess-cursor-1.jsonl"),
      subagents: [
        {
          path: join(FIXTURES, "cursor", "sess-cursor-1", "subagents", "agent-sub-1.jsonl"),
          text: await readFixture("cursor", "sess-cursor-1", "subagents", "agent-sub-1.jsonl"),
        },
      ],
    });
    expect(session.harness).toBe("cursor");
    expect(session.sessionId.startsWith("sess-cursor-1-")).toBe(true);
    expect(session.trajectories).toHaveLength(2);
    const root = session.trajectories[0]!;
    expect(root.steps[0]?.text).toBe("Fix the failing auth test in /tmp/demo-app.");
    const actions = root.steps.flatMap((step) => step.actions);
    expect(actions.find((item) => item.actionId === "call_read")?.canonicalType).toBe("file_read");
    expect(actions.find((item) => item.actionId === "call_edit")?.canonicalType).toBe("file_write");
    expect(actions.find((item) => item.actionId === "call_shell")?.canonicalType).toBe("shell_command");
    expect(actions.find((item) => item.actionId === "call_shell")?.command).toBe("pytest tests/test_auth.py");
    const child = session.trajectories[1]!;
    expect(child.parentReason).toBe("subagent");
    expect(child.parentTrajectoryId).toBe(session.sessionId);
    expect(detectSubagentOrphan(session)).toEqual([]);
    const atif = sessionToAtifJsonl(session);
    expect(validateAtifJsonl(atif, { strict: true }).ok).toBe(true);
    expect(atif).toContain('"canonical"');
  });

  test("maps composer JSON tool errors and inclusive usage", async () => {
    const session = parseCursorSession({
      path: join(FIXTURES, "cursor", "composer-export.json"),
      text: await readFixture("cursor", "composer-export.json"),
    });
    expect(session.sessionId).toBe("sess-cursor-json");
    expect(session.cwd).toBe("/tmp/demo-app");
    const failed = session.trajectories[0]!.steps.flatMap((step) => step.actions)[0];
    expect(failed?.errored).toBe(true);
    expect(failed?.outputText).toContain("ENOENT");
    expect(failed?.canonicalType).toBe("file_read");
    const usage = session.trajectories[0]!.steps.find((step) => step.metrics?.costUsd === 0.0011);
    expect(usage?.metrics?.inputTokens).toBe(100);
    expect(usage?.metrics?.cacheReadTokens).toBe(20);
    expect(validateAtifJsonl(sessionToAtifJsonl(session), { strict: true }).ok).toBe(true);
  });

  test("maps markdown chat exports and cancelled turns", async () => {
    const markdown = parseCursorSession({
      path: join(FIXTURES, "cursor", "chat-export.md"),
      text: await readFixture("cursor", "chat-export.md"),
    });
    expect(markdown.sessionId).toBe("sess-cursor-md");
    const write = markdown.trajectories[0]!.steps.flatMap((step) => step.actions)[0];
    expect(write?.canonicalType).toBe("file_write");
    expect(write?.path).toBe("/tmp/demo-app/src/health.ts");

    const cancelled = parseCursorSession({
      path: "cancelled.jsonl",
      text: [
        '{"role":"user","message":{"content":[{"type":"text","text":"<user_query>Stop after this</user_query>"}]}}',
        '{"role":"assistant","message":{"content":[{"type":"text","text":"Working"}]}}',
        '{"type":"turn_ended","status":"aborted","error":"User aborted request"}',
      ].join("\n"),
    });
    expect(cancelled.trajectories[0]?.status).toBe("cancelled");
  });

  test("keeps a single JSONL message and unique tool IDs across replies", () => {
    const single = parseCursorSession({
      path: "prompt-only.jsonl",
      text: '{"role":"user","message":{"content":[{"type":"text","text":"<user_query>Start here</user_query>"}]}}\n',
    });
    expect(single.trajectories[0]?.steps).toHaveLength(1);
    expect(single.trajectories[0]?.steps[0]?.text).toBe("Start here");

    const markdown = parseCursorSession({
      path: "two-tools.md",
      text: ["## User", "Edit then write.", "", "## Assistant", "Reading.", "", "### Tool: Read", "path: /tmp/demo-app/a.ts", "", "ok", "", "## Assistant", "Writing.", "", "### Tool: Write", "path: /tmp/demo-app/b.ts", "", "wrote"].join("\n"),
    });
    const ids = markdown.trajectories[0]!.steps.flatMap((step) => step.actions).map((action) => action.actionId);
    expect(ids).toEqual(["md-1", "md-2"]);
    expect(validateAtifJsonl(sessionToAtifJsonl(markdown), { strict: true }).ok).toBe(true);

    const jsonl = parseCursorSession({
      path: "anon-tools.jsonl",
      text: [
        '{"role":"user","message":{"content":[{"type":"text","text":"<user_query>Do both</user_query>"}]}}',
        '{"role":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"path":"/tmp/demo-app/a.ts"}}]}}',
        '{"role":"assistant","message":{"content":[{"type":"tool_use","name":"Write","input":{"path":"/tmp/demo-app/b.ts"}}]}}',
      ].join("\n"),
    });
    const jsonlIds = jsonl.trajectories[0]!.steps.flatMap((step) => step.actions).map((action) => action.actionId);
    expect(new Set(jsonlIds).size).toBe(jsonlIds.length);
    expect(validateAtifJsonl(sessionToAtifJsonl(jsonl), { strict: true }).ok).toBe(true);
  });
});

describe("Devin adapter", () => {
  test("maps ATIF v1.7 exports, tool errors, edits, and usage", async () => {
    const session = parseDevinSession({
      path: join(FIXTURES, "devin", "sess-devin-1.json"),
      text: await readFixture("devin", "sess-devin-1.json"),
    });
    expect(session.harness).toBe("devin");
    expect(session.sessionId).toBe("sess-devin-1");
    expect(session.cwd).toBe("/tmp/demo-app");
    const root = session.trajectories[0]!;
    expect(root.steps[0]?.text).toBe("Fix the failing auth test.");
    const missing = root.steps.flatMap((step) => step.actions).find((item) => item.actionId === "call_missing");
    expect(missing?.errored).toBe(true);
    expect(missing?.canonicalType).toBe("file_read");
    const edit = root.steps.flatMap((step) => step.actions).find((item) => item.actionId === "call_edit");
    expect(edit?.canonicalType).toBe("file_write");
    const shell = root.steps.flatMap((step) => step.actions).find((item) => item.actionId === "call_exec");
    expect(shell?.canonicalType).toBe("shell_command");
    expect(shell?.exitCode).toBe(0);
    const costed = root.steps.find((step) => step.metrics?.costUsd === 0.0024);
    expect(costed?.metrics?.inputTokens).toBe(180);
    expect(costed?.metrics?.cacheReadTokens).toBe(60);
    const atif = sessionToAtifJsonl(session);
    expect(validateAtifJsonl(atif, { strict: true }).ok).toBe(true);
    const roundTrip = sessionsFromAtifJsonl(atif)[0]!;
    expect(roundTrip.harness).toBe("devin");
  });

  test("maps chat-message JSONL tool results and exit codes", async () => {
    const session = parseDevinSession({
      path: join(FIXTURES, "devin", "sess-devin-chat.jsonl"),
      text: await readFixture("devin", "sess-devin-chat.jsonl"),
    });
    const shell = session.trajectories[0]!.steps.flatMap((step) => step.actions)[0];
    expect(shell?.command).toBe("ls /tmp/demo-app");
    expect(shell?.exitCode).toBe(0);
    expect(shell?.errored).toBe(false);
    expect(session.trajectories[0]?.status).toBe("completed");
    expect(validateAtifJsonl(sessionToAtifJsonl(session), { strict: true }).ok).toBe(true);
  });

  test("keeps a single chat message and separates same-named dumps by path", () => {
    const single = parseDevinSession({
      path: "/tmp/project-a/chat.jsonl",
      text: '{"role":"user","content":"Only the prompt"}\n',
    });
    expect(single.trajectories[0]?.steps[0]?.text).toBe("Only the prompt");

    const first = parseDevinSession({
      path: "/tmp/project-a/chat.jsonl",
      text: '{"role":"user","content":"First project"}\n',
    });
    const second = parseDevinSession({
      path: "/tmp/project-b/chat.jsonl",
      text: '{"role":"user","content":"Second project"}\n',
    });
    expect(first.sessionId).not.toBe(second.sessionId);
    expect(first.sessionId.startsWith("chat-")).toBe(true);
  });
});

describe("opencode adapter", () => {
  test("registers opencode on the shared harness list", () => {
    expect(HARNESS_NAMES).toContain("opencode");
    expect(HARNESS_NAMES).toContain("cursor");
    expect(HARNESS_NAMES).toContain("devin");
  });

  test("parses the JSON storage tree with tools, subagents, compaction, tokens, and cost", async () => {
    const path = join(FIXTURES, "opencode", "json", "storage", "session", "proj_demo", "ses_oc_json.json");
    const session = await loadOpencodeSession(path);
    expect(session.sessionId).toBe("ses_oc_json");
    expect(session.harness).toBe("opencode");
    expect(session.cwd).toBe("/tmp/demo-app");
    expect(session.trajectories).toHaveLength(2);
    const root = session.trajectories[0]!;
    expect(root.steps.some((step) => step.source === "user" && step.text.includes("Inspect auth"))).toBe(true);
    const read = root.steps.flatMap((step) => step.actions).find((action) => action.actionId === "call_oc_read");
    expect(read?.canonicalType).toBe("file_read");
    expect(read?.path).toBe("missing.py");
    expect(read?.errored).toBe(true);
    const bash = root.steps.flatMap((step) => step.actions).find((action) => action.actionId === "call_oc_bash");
    expect(bash?.canonicalType).toBe("shell_command");
    expect(bash?.command).toBe("pytest tests/test_auth.py");
    expect(bash?.exitCode).toBe(1);
    const task = root.steps.flatMap((step) => step.actions).find((action) => action.actionId === "call_oc_task");
    expect(task?.canonicalType).toBe("subagent");
    expect(task?.childTrajectoryId).toBe("ses_oc_child");
    const child = session.trajectories[1]!;
    expect(child.parentReason).toBe("subagent");
    expect(child.parentTrajectoryId).toBe("ses_oc_json");
    expect(child.steps.some((step) => step.text.includes("Found tests/test_auth.py"))).toBe(true);
    const compact = root.steps.find((step) => step.compaction);
    expect(compact?.compaction?.summary).toContain("auth test still failing");
    const costed = root.steps.find((step) => step.metrics?.costUsd === 0.0042);
    expect(costed?.metrics?.inputTokens).toBe(1225);
    expect(costed?.metrics?.outputTokens).toBe(50);
    expect(costed?.metrics?.cacheReadTokens).toBe(20);
    expect(costed?.metrics?.reasoningTokens).toBe(10);
    const atif = sessionToAtifJsonl(session);
    expect(validateAtifJsonl(atif, { strict: true }).ok).toBe(true);
    const restored = sessionsFromAtifJsonl(atif)[0]!;
    expect(restored.harness).toBe("opencode");
  });

  test("reads 1.x and 2.x SQLite stores in read-only mode", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-oc-db-"));
    const v1 = join(work, "opencode.db");
    const v2 = join(work, "opencode-v2.db");
    await writeOpencodeV1Db(v1);
    await writeOpencodeV2Db(v2);

    const v1Session = await loadOpencodeSession(`${v1}#ses_oc_v1`);
    expect(v1Session.trajectories).toHaveLength(2);
    const edit = v1Session.trajectories[0]!.steps.flatMap((step) => step.actions).find((action) => action.actionId === "call_v1_edit");
    expect(edit?.canonicalType).toBe("file_write");
    expect(edit?.path).toBe("src/auth.py");
    expect(v1Session.trajectories[1]?.parentReason).toBe("subagent");
    expect(v1Session.trajectories[0]?.steps.some((step) => step.metrics?.costUsd === 0.002)).toBe(true);
    expect(validateAtifJsonl(sessionToAtifJsonl(v1Session), { strict: true }).ok).toBe(true);

    const v2Session = await loadOpencodeSession(`${v2}#ses_oc_v2`);
    const shell = v2Session.trajectories[0]!.steps.flatMap((step) => step.actions).find((action) => action.actionId === "call_v2_shell");
    expect(shell?.canonicalType).toBe("shell_command");
    expect(shell?.exitCode).toBe(0);
    const write = v2Session.trajectories[0]!.steps.flatMap((step) => step.actions).find((action) => action.actionId === "call_v2_edit");
    expect(write?.path).toBe("main.go");
    expect(v2Session.trajectories[0]?.steps.some((step) => step.compaction?.summary?.includes("Compacted v2"))).toBe(true);
    expect(v2Session.trajectories[0]?.steps.some((step) => step.metrics?.costUsd === 0.0033)).toBe(true);
    expect(validateAtifJsonl(sessionToAtifJsonl(v2Session), { strict: true }).ok).toBe(true);

    const discovered = await discoverSessions({ paths: [v1], harnesses: ["opencode"] });
    expect(discovered).toHaveLength(1);
    expect(discovered[0]?.path).toBe(`${v1}#ses_oc_v1`);
  });

  test("loads relative JSON storage paths and keeps child files in the parent fingerprint", async () => {
    const fixtureRoot = join(FIXTURES, "opencode", "json");
    const previous = process.cwd();
    process.chdir(fixtureRoot);
    try {
      const session = await loadOpencodeSession("storage/session/proj_demo/ses_oc_json.json");
      expect(session.trajectories[0]?.steps.length).toBeGreaterThan(0);
      expect(session.trajectories).toHaveLength(2);
    } finally {
      process.chdir(previous);
    }

    const work = await mkdtemp(join(tmpdir(), "tracekit-oc-rel-"));
    const copied = join(work, "json");
    await copyDir(join(FIXTURES, "opencode", "json"), copied);
    const store = join(work, "store");
    const first = await runIngest({
      paths: [copied],
      harnesses: ["opencode"],
      out: store,
    });
    expect(first.session_count).toBe(1);
    const childPart = join(copied, "storage", "part", "msg_oc_child_asst", "prt_oc_child_text.json");
    const original = await readFile(childPart, "utf8");
    await writeFile(childPart, original.replace("Found tests/test_auth.py", "Found tests/test_auth.py updated"));
    const second = await runIngest({
      paths: [copied],
      harnesses: ["opencode"],
      out: store,
    });
    expect(second.updated_count).toBe(1);
  });

  test("walks a parent directory without duplicating JSON child sessions", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-oc-walk-"));
    const store = join(work, "store");
    const ingest = await runIngest({
      paths: [join(FIXTURES, "opencode")],
      harnesses: ["opencode"],
      out: store,
    });
    expect(ingest.session_count).toBe(1);
    const exported = await runCliExport(store, join(work, "out.atif.jsonl"));
    expect(exported).toContain("ses_oc_json");
  });

  test("reads a custom SQLite filename and skips a corrupt neighbor database", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-oc-custom-"));
    const custom = join(work, "sessions.sqlite");
    await writeOpencodeV2Db(custom);
    const session = await loadOpencodeSession(`${custom}#ses_oc_v2`);
    expect(session.sessionId).toBe("ses_oc_v2");

    const root = join(work, "opencode");
    await mkdir(root, { recursive: true });
    await writeOpencodeV2Db(join(root, "opencode.db"));
    await writeFile(join(root, "opencode-dev.db"), "not a sqlite database");
    const detailed = await discoverSessionsDetailed({ opencodeRoot: root, harnesses: ["opencode"], home: work });
    expect(detailed.sessions).toHaveLength(1);
    expect(detailed.skipped.some((item) => item.path.endsWith("opencode-dev.db"))).toBe(true);
  });

  test("prunes a deleted SQLite session while the database file remains", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-oc-prune-"));
    const dbPath = join(work, "opencode.db");
    await writeOpencodeV2Db(dbPath, "ses_oc_v2_b");
    const store = join(work, "store");
    const first = await runIngest({ paths: [dbPath], harnesses: ["opencode"], out: store });
    expect(first.session_count).toBe(2);
    await deleteOpencodeV2Session(dbPath, "ses_oc_v2");
    const second = await runIngest({ paths: [dbPath], harnesses: ["opencode"], out: store, prune: true });
    expect(second.session_count).toBe(1);
    expect(second.deleted.map((item) => item.session_id)).toContain("ses_oc_v2");
    expect(second.pruned_count).toBe(1);
  });

  test("ignores path traversal in legacy message ids", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-oc-escape-"));
    const storage = join(work, "storage");
    await mkdir(join(storage, "session", "proj_demo"), { recursive: true });
    await mkdir(join(storage, "message", "ses_escape"), { recursive: true });
    await writeFile(
      join(storage, "session", "proj_demo", "ses_escape.json"),
      JSON.stringify({ id: "ses_escape", directory: "/tmp/demo-app", version: "1.0.0", time: { created: 1, updated: 2 } }),
    );
    await writeFile(
      join(storage, "message", "ses_escape", "msg_escape.json"),
      JSON.stringify({ id: "../outside", role: "user", time: { created: 1 } }),
    );
    await mkdir(join(work, "outside"), { recursive: true });
    await writeFile(join(work, "outside", "prt.json"), JSON.stringify({ type: "text", text: "leaked" }));
    const session = await loadOpencodeSession(join(storage, "session", "proj_demo", "ses_escape.json"));
    expect(JSON.stringify(session)).not.toContain("leaked");
  });
});

async function copyDir(from: string, to: string): Promise<void> {
  const { cp } = await import("node:fs/promises");
  await cp(from, to, { recursive: true });
}

async function runCliExport(store: string, out: string): Promise<string> {
  const { sessionsToAtifJsonl } = await import("../src/atif/document");
  const { readCachedSessions } = await import("../src/store/index-db");
  const cached = await readCachedSessions(store);
  const jsonl = sessionsToAtifJsonl(cached.map((item) => ({ session: item.session })));
  const { writeFile } = await import("node:fs/promises");
  await writeFile(out, jsonl);
  const validated = validateAtifJsonl(jsonl, { strict: true });
  expect(validated.ok).toBe(true);
  return jsonl;
}
