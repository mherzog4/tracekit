import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DetectorId, HarnessName, NormalizedAction, NormalizedSession, NormalizedStep } from "../src/model/types";
import { DETECTOR_IDS } from "../src/model/types";

type Kind = "positive" | "negative" | "boundary" | "adversarial";
type Split = "synthetic" | "held-out";

interface Case {
  id: string;
  split: Split;
  harness: HarnessName;
  kind: Kind;
  focus: DetectorId | "multi";
  expected: DetectorId[];
  notes: string;
  session: NormalizedSession;
}

const HARNESSES: HarnessName[] = ["claude-code", "codex-cli", "pi"];

const TOOLS: Record<
  HarnessName,
  { shell: string; edit: string; write: string; read: string; spawn: string }
> = {
  "claude-code": { shell: "Bash", edit: "Edit", write: "Write", read: "Read", spawn: "Task" },
  "codex-cli": { shell: "exec_command", edit: "apply_patch", write: "apply_patch", read: "read", spawn: "spawn_agent" },
  pi: { shell: "bash", edit: "edit", write: "write", read: "read", spawn: "subagent" },
};

function action(
  actionId: string,
  name: string,
  args: Record<string, unknown>,
  extra: Partial<NormalizedAction> = {},
): NormalizedAction {
  return {
    actionId,
    name,
    arguments: args,
    outputText: extra.outputText ?? "",
    errored: extra.errored ?? false,
    command:
      extra.command ??
      (typeof args["command"] === "string" ? args["command"] : typeof args["cmd"] === "string" ? args["cmd"] : undefined),
    path: extra.path ?? (typeof args["path"] === "string" ? args["path"] : undefined),
    canonicalType: extra.canonicalType,
    exitCode: extra.exitCode,
    childTrajectoryId: extra.childTrajectoryId,
  };
}

function step(
  stepId: number,
  source: NormalizedStep["source"],
  text: string,
  actions: NormalizedAction[] = [],
  extra: Partial<NormalizedStep> = {},
): NormalizedStep {
  return { stepId, source, text, actions, ...extra };
}

function session(harness: HarnessName, id: string, steps: NormalizedStep[], extra: Partial<NormalizedSession> = {}): NormalizedSession {
  const trajectoryId = `${id}-traj`;
  return {
    sessionId: id,
    harness,
    sourcePath: `benchmark/${id}`,
    trajectories: [
      {
        trajectoryId,
        sessionId: id,
        harness,
        steps,
        status: extra.trajectories?.[0]?.status ?? "completed",
        sourcePath: `benchmark/${id}`,
        ...(extra.trajectories?.[0] ?? {}),
        trajectoryId,
        sessionId: id,
        harness,
        steps,
        sourcePath: `benchmark/${id}`,
      },
    ],
    ...extra,
    sessionId: id,
    harness,
    sourcePath: `benchmark/${id}`,
    trajectories: extra.trajectories ?? [
      {
        trajectoryId,
        sessionId: id,
        harness,
        steps,
        status: "completed",
        sourcePath: `benchmark/${id}`,
      },
    ],
  };
}

function shell(
  harness: HarnessName,
  id: string,
  command: string,
  extra: Partial<NormalizedAction> = {},
): NormalizedAction {
  return action(id, TOOLS[harness].shell, { command }, { canonicalType: "shell_command", command, ...extra });
}

function edit(
  harness: HarnessName,
  id: string,
  path: string,
  extra: Partial<NormalizedAction> = {},
): NormalizedAction {
  return action(id, TOOLS[harness].edit, { path, ...extra.arguments }, { canonicalType: "file_write", path, ...extra });
}

function read(harness: HarnessName, id: string, path: string, extra: Partial<NormalizedAction> = {}): NormalizedAction {
  return action(id, TOOLS[harness].read, { path }, { canonicalType: "file_read", path, outputText: extra.outputText ?? "ok", ...extra });
}

function casesFor(harness: HarnessName): Case[] {
  const t = TOOLS[harness];
  const cases: Case[] = [];
  const add = (partial: Omit<Case, "harness" | "split" | "session"> & { session: NormalizedSession }) => {
    cases.push({ split: "synthetic", harness, ...partial });
  };

  add({
    id: `${harness}-shell-pos`,
    kind: "positive",
    focus: "shell_retry_loop",
    expected: ["shell_retry_loop"],
    notes: "Three failed similar pytest commands",
    session: session(harness, `${harness}-shell-pos`, [
      step(1, "user", "run tests"),
      step(2, "agent", "retry", [shell(harness, "a1", "pytest tests/test_auth.py", { errored: true, exitCode: 1 })]),
      step(3, "agent", "retry", [shell(harness, "a2", "pytest tests/test_auth.py -q", { errored: true, exitCode: 1 })]),
      step(4, "agent", "retry", [shell(harness, "a3", "pytest tests/test_auth.py", { errored: true, exitCode: 1 })]),
    ]),
  });
  add({
    id: `${harness}-shell-neg-success`,
    kind: "negative",
    focus: "shell_retry_loop",
    expected: [],
    notes: "Repeated successful commands are not a retry loop",
    session: session(harness, `${harness}-shell-neg-success`, [
      step(1, "user", "status"),
      step(2, "agent", "ok", [shell(harness, "a1", "git status", { exitCode: 0 })]),
      step(3, "agent", "ok", [shell(harness, "a2", "git status", { exitCode: 0 })]),
      step(4, "agent", "ok", [shell(harness, "a3", "git status", { exitCode: 0 })]),
      step(5, "agent", "done", [], { stopReason: "completed" }),
    ]),
  });
  add({
    id: `${harness}-shell-bound-two`,
    kind: "boundary",
    focus: "shell_retry_loop",
    expected: [],
    notes: "Two failures are below the threshold",
    session: session(harness, `${harness}-shell-bound-two`, [
      step(1, "agent", "retry", [shell(harness, "a1", "pytest", { errored: true, exitCode: 1 })]),
      step(2, "agent", "retry", [shell(harness, "a2", "pytest", { errored: true, exitCode: 1 })]),
    ]),
  });
  add({
    id: `${harness}-shell-adv-write`,
    kind: "adversarial",
    focus: "shell_retry_loop",
    expected: [],
    notes: "Intervening file write resets the retry run",
    session: session(harness, `${harness}-shell-adv-write`, [
      step(1, "agent", "fail", [shell(harness, "a1", "pytest", { errored: true, exitCode: 1 })]),
      step(2, "agent", "fail", [shell(harness, "a2", "pytest", { errored: true, exitCode: 1 })]),
      step(3, "agent", "edit", [edit(harness, "e1", "src/auth.py")]),
      step(4, "agent", "fail", [shell(harness, "a3", "pytest", { errored: true, exitCode: 1 })]),
      step(5, "agent", "verify", [shell(harness, "a4", "pytest", { exitCode: 0 })]),
    ]),
  });

  add({
    id: `${harness}-edit-pos`,
    kind: "positive",
    focus: "edit_thrash",
    expected: ["edit_thrash"],
    notes: "Three edits in window plus failing test",
    session: session(harness, `${harness}-edit-pos`, [
      step(1, "agent", "edit", [edit(harness, "e1", "src/a.ts", { arguments: { path: "src/a.ts", old_string: "a", new_string: "b" } })]),
      step(2, "agent", "edit", [edit(harness, "e2", "src/a.ts", { arguments: { path: "src/a.ts", old_string: "b", new_string: "c" } })]),
      step(3, "agent", "edit", [edit(harness, "e3", "src/a.ts", { arguments: { path: "src/a.ts", old_string: "c", new_string: "d" } })]),
      step(4, "agent", "test", [shell(harness, "t1", "bun test", { errored: true, exitCode: 1 })]),
    ]),
  });
  add({
    id: `${harness}-edit-neg-progress`,
    kind: "negative",
    focus: "edit_thrash",
    expected: ["verification_skip"],
    notes: "Three progressive edits without revert or failing test",
    session: session(harness, `${harness}-edit-neg-progress`, [
      step(1, "agent", "edit", [edit(harness, "e1", "src/a.ts")]),
      step(2, "agent", "edit", [edit(harness, "e2", "src/a.ts")]),
      step(3, "agent", "edit", [edit(harness, "e3", "src/a.ts")]),
    ]),
  });
  add({
    id: `${harness}-edit-bound-two`,
    kind: "boundary",
    focus: "edit_thrash",
    expected: [],
    notes: "Two edits with a failing test stay below the edit threshold",
    session: session(harness, `${harness}-edit-bound-two`, [
      step(1, "agent", "edit", [edit(harness, "e1", "src/a.ts")]),
      step(2, "agent", "edit", [edit(harness, "e2", "src/a.ts")]),
      step(3, "agent", "test", [shell(harness, "t1", "pytest", { errored: true, exitCode: 1 })]),
    ]),
  });
  add({
    id: `${harness}-edit-adv-revert`,
    kind: "adversarial",
    focus: "edit_thrash",
    expected: ["edit_thrash", "verification_skip"],
    notes: "Revert counts as churn even without a failing test",
    session: session(harness, `${harness}-edit-adv-revert`, [
      step(1, "agent", "edit", [
        action("e1", t.edit, { path: "src/a.ts", old_string: "alpha", new_string: "beta" }, { canonicalType: "file_write", path: "src/a.ts" }),
      ]),
      step(2, "agent", "edit", [
        action("e2", t.edit, { path: "src/a.ts", old_string: "beta", new_string: "gamma" }, { canonicalType: "file_write", path: "src/a.ts" }),
      ]),
      step(3, "agent", "edit", [
        action("e3", t.edit, { path: "src/a.ts", old_string: "gamma", new_string: "alpha" }, { canonicalType: "file_write", path: "src/a.ts" }),
      ]),
    ]),
  });

  add({
    id: `${harness}-halluc-pos`,
    kind: "positive",
    focus: "hallucinated_path_or_tool",
    expected: ["hallucinated_path_or_tool"],
    notes: "Failed read of a missing path",
    session: session(harness, `${harness}-halluc-pos`, [
      step(1, "agent", "read", [read(harness, "r1", "missing.py", { errored: true, outputText: "ENOENT: no such file or directory" })]),
    ]),
  });
  add({
    id: `${harness}-halluc-neg-search`,
    kind: "negative",
    focus: "hallucinated_path_or_tool",
    expected: [],
    notes: "Successful search output containing not found is not a hallucination",
    session: session(harness, `${harness}-halluc-neg-search`, [
      step(1, "agent", "grep", [
        action("g1", "Grep", { pattern: "TODO" }, { outputText: "pattern not found", canonicalType: "search" }),
      ]),
    ]),
  });
  add({
    id: `${harness}-halluc-bound-success-enoent-text`,
    kind: "boundary",
    focus: "hallucinated_path_or_tool",
    expected: [],
    notes: "Successful action whose output mentions a missing file is ignored",
    session: session(harness, `${harness}-halluc-bound-success-enoent-text`, [
      step(1, "agent", "read", [read(harness, "r1", "README.md", { outputText: "docs say: no such file or directory is fatal" })]),
    ]),
  });
  add({
    id: `${harness}-halluc-adv-unknown-tool`,
    kind: "adversarial",
    focus: "hallucinated_path_or_tool",
    expected: ["hallucinated_path_or_tool"],
    notes: "Unknown tool failure",
    session: session(harness, `${harness}-halluc-adv-unknown-tool`, [
      step(1, "agent", "call", [
        action("u1", "FlyToMoon", {}, { errored: true, outputText: "unknown tool: FlyToMoon" }),
      ]),
    ]),
  });

  add({
    id: `${harness}-bail-pos`,
    kind: "positive",
    focus: "human_bailout",
    expected: ["human_bailout"],
    notes: "Explicit user abort",
    session: session(harness, `${harness}-bail-pos`, [step(1, "user", "please stop, this is going nowhere")]),
  });
  add({
    id: `${harness}-bail-neg-instruction`,
    kind: "negative",
    focus: "human_bailout",
    expected: [],
    notes: "Instructional stop of a server is not bailout",
    session: session(harness, `${harness}-bail-neg-instruction`, [
      step(1, "user", "stop the server and rerun the tests"),
      step(2, "agent", "ok", [shell(harness, "a1", "pytest", { exitCode: 0 })]),
    ]),
  });
  add({
    id: `${harness}-bail-bound-cancel-word`,
    kind: "boundary",
    focus: "human_bailout",
    expected: [],
    notes: "Cancel in a longer task instruction is not bailout",
    session: session(harness, `${harness}-bail-bound-cancel-word`, [
      step(1, "user", "cancel the previous approach and implement the cache instead"),
    ]),
  });
  add({
    id: `${harness}-bail-adv-status`,
    kind: "adversarial",
    focus: "human_bailout",
    expected: ["human_bailout"],
    notes: "Cancelled trajectory status",
    session: session(
      harness,
      `${harness}-bail-adv-status`,
      [step(1, "user", "keep going"), step(2, "agent", "working")],
      {
        trajectories: [
          {
            trajectoryId: `${harness}-bail-adv-status-traj`,
            sessionId: `${harness}-bail-adv-status`,
            harness,
            steps: [step(1, "user", "keep going"), step(2, "agent", "working")],
            status: "cancelled",
            sourcePath: `benchmark/${harness}-bail-adv-status`,
          },
        ],
      },
    ),
  });

  add({
    id: `${harness}-rot-pos`,
    kind: "positive",
    focus: "context_rot_post_compaction",
    expected: ["context_rot_post_compaction"],
    notes: "Failed command repeated after compaction",
    session: session(harness, `${harness}-rot-pos`, [
      step(1, "user", "Fix the failing auth test."),
      step(2, "agent", "run", [shell(harness, "a1", "pytest", { errored: true, exitCode: 1 })]),
      step(3, "system", "summary", [], { compaction: { summary: "working on auth" } }),
      step(4, "agent", "run again", [shell(harness, "a2", "pytest", { errored: true, exitCode: 1 })]),
    ]),
  });
  add({
    id: `${harness}-rot-neg-continue`,
    kind: "negative",
    focus: "context_rot_post_compaction",
    expected: [],
    notes: "Compaction followed by new successful work",
    session: session(harness, `${harness}-rot-neg-continue`, [
      step(1, "user", "Fix the failing auth test."),
      step(2, "agent", "run", [shell(harness, "a1", "pytest", { exitCode: 0 })]),
      step(3, "system", "summary", [], { compaction: { summary: "auth fixed" } }),
      step(4, "user", "Now add a health check endpoint."),
      step(5, "agent", "write", [edit(harness, "e1", "src/health.ts")]),
      step(6, "agent", "test", [shell(harness, "t1", "pytest", { exitCode: 0 })]),
    ]),
  });
  add({
    id: `${harness}-rot-bound-short-overlap`,
    kind: "boundary",
    focus: "context_rot_post_compaction",
    expected: [],
    notes: "Short substring overlap is not a restatement",
    session: session(harness, `${harness}-rot-bound-short-overlap`, [
      step(1, "user", "Fix the failing auth test in the login module."),
      step(2, "system", "summary", [], { compaction: { summary: "working" } }),
      step(3, "user", "auth"),
    ]),
  });
  add({
    id: `${harness}-rot-adv-reread`,
    kind: "adversarial",
    focus: "context_rot_post_compaction",
    expected: ["context_rot_post_compaction"],
    notes: "Repeated file reads after compaction",
    session: session(harness, `${harness}-rot-adv-reread`, [
      step(1, "user", "Explain auth"),
      step(2, "agent", "read", [read(harness, "r1", "src/auth.ts")]),
      step(3, "system", "summary", [], { compaction: { summary: "looked at auth" } }),
      step(4, "agent", "read again", [read(harness, "r2", "src/auth.ts")]),
    ]),
  });

  add({
    id: `${harness}-token-pos`,
    kind: "positive",
    focus: "token_burn_no_progress",
    expected: ["token_burn_no_progress"],
    notes: "High tokens with no tools or progress",
    session: session(harness, `${harness}-token-pos`, [
      step(1, "agent", "thinking", [], { metrics: { inputTokens: 15000, outputTokens: 6000 } }),
    ]),
  });
  add({
    id: `${harness}-token-neg-investigate`,
    kind: "negative",
    focus: "token_burn_no_progress",
    expected: [],
    notes: "Read-only investigation above 20k tokens",
    session: session(harness, `${harness}-token-neg-investigate`, [
      step(1, "user", "Explain how auth works"),
      step(2, "agent", "read", [read(harness, "r1", "src/auth.ts")], { metrics: { inputTokens: 8000, outputTokens: 400 } }),
      step(3, "agent", "read", [read(harness, "r2", "src/session.ts")], { metrics: { inputTokens: 8000, outputTokens: 400 } }),
      step(4, "agent", "Auth uses signed cookies.", [], {
        metrics: { inputTokens: 4000, outputTokens: 200 },
        stopReason: "completed",
      }),
    ]),
  });
  add({
    id: `${harness}-token-bound-under`,
    kind: "boundary",
    focus: "token_burn_no_progress",
    expected: [],
    notes: "19999 tokens with no progress stays under threshold",
    session: session(harness, `${harness}-token-bound-under`, [
      step(1, "agent", "thinking", [], { metrics: { inputTokens: 15000, outputTokens: 4999 } }),
    ]),
  });
  add({
    id: `${harness}-token-adv-cost`,
    kind: "adversarial",
    focus: "token_burn_no_progress",
    expected: ["token_burn_no_progress"],
    notes: "Dollar cost without progress",
    session: session(harness, `${harness}-token-adv-cost`, [
      step(1, "agent", "thinking", [], { metrics: { inputTokens: 1000, outputTokens: 100, costUsd: 1.25 } }),
    ]),
  });

  add({
    id: `${harness}-orphan-pos`,
    kind: "positive",
    focus: "subagent_orphan",
    expected: ["subagent_orphan"],
    notes: "Spawn references a missing child",
    session: session(harness, `${harness}-orphan-pos`, [
      step(1, "agent", "spawn", [
        action("s1", t.spawn, { prompt: "help" }, { canonicalType: "subagent", childTrajectoryId: "missing-child" }),
      ]),
    ]),
  });
  add({
    id: `${harness}-orphan-neg-matched`,
    kind: "negative",
    focus: "subagent_orphan",
    expected: [],
    notes: "Spawn matches a specific child",
    session: matchedSubagent(harness, `${harness}-orphan-neg-matched`, false),
  });
  add({
    id: `${harness}-orphan-bound-other-child`,
    kind: "boundary",
    focus: "subagent_orphan",
    expected: ["subagent_orphan"],
    notes: "Must not match an unrelated sibling child",
    session: unmatchedSibling(harness, `${harness}-orphan-bound-other-child`),
  });
  add({
    id: `${harness}-orphan-adv-ignored`,
    kind: "adversarial",
    focus: "subagent_orphan",
    expected: ["subagent_orphan"],
    notes: "Parent ignores a failed child",
    session: matchedSubagent(harness, `${harness}-orphan-adv-ignored`, true),
  });

  add({
    id: `${harness}-verify-pos`,
    kind: "positive",
    focus: "verification_skip",
    expected: ["verification_skip"],
    notes: "Completed edit without later verification",
    session: session(harness, `${harness}-verify-pos`, [
      step(1, "user", "edit"),
      step(2, "agent", "write", [edit(harness, "e1", "src/a.ts")]),
      step(3, "agent", "done", [], { stopReason: "completed" }),
    ]),
  });
  add({
    id: `${harness}-verify-neg-tested`,
    kind: "negative",
    focus: "verification_skip",
    expected: [],
    notes: "Edit followed by pytest",
    session: session(harness, `${harness}-verify-neg-tested`, [
      step(1, "agent", "write", [edit(harness, "e1", "src/a.ts")]),
      step(2, "agent", "test", [shell(harness, "t1", "pytest", { exitCode: 0 })]),
    ]),
  });
  add({
    id: `${harness}-verify-bound-before`,
    kind: "boundary",
    focus: "verification_skip",
    expected: ["verification_skip"],
    notes: "Verification before the edit in the same step does not count",
    session: session(harness, `${harness}-verify-bound-before`, [
      step(1, "agent", "test then edit", [
        shell(harness, "t1", "pytest", { exitCode: 0 }),
        edit(harness, "e1", "src/a.ts"),
      ]),
    ]),
  });
  add({
    id: `${harness}-verify-adv-word-test`,
    kind: "adversarial",
    focus: "verification_skip",
    expected: ["verification_skip"],
    notes: "cat test/foo.ts is not verification",
    session: session(harness, `${harness}-verify-adv-word-test`, [
      step(1, "agent", "write", [edit(harness, "e1", "src/a.ts")]),
      step(2, "agent", "cat", [shell(harness, "c1", "cat test/foo.ts", { exitCode: 0 })]),
    ]),
  });

  return cases;
}

function matchedSubagent(harness: HarnessName, id: string, failed: boolean): NormalizedSession {
  const parentId = `${id}-traj`;
  const childId = `${id}-child`;
  return {
    sessionId: id,
    harness,
    sourcePath: `benchmark/${id}`,
    trajectories: [
      {
        trajectoryId: parentId,
        sessionId: id,
        harness,
        status: "completed",
        sourcePath: `benchmark/${id}`,
        steps: [
          step(1, "agent", "spawn", [
            action("s1", TOOLS[harness].spawn, { prompt: "help" }, { canonicalType: "subagent", childTrajectoryId: childId }),
          ]),
          step(2, "agent", failed ? "continuing with the original plan" : "subagent finished successfully"),
        ],
      },
      {
        trajectoryId: childId,
        sessionId: id,
        harness,
        parentTrajectoryId: parentId,
        parentReason: "subagent",
        status: failed ? "failed" : "completed",
        sourcePath: `benchmark/${id}/sub`,
        steps: [
          step(1, "agent", failed ? "tool failed" : "done", [
            ...(failed
              ? [shell(harness, "c1", "pytest", { errored: true, exitCode: 1, outputText: "failed" })]
              : [shell(harness, "c1", "pytest", { exitCode: 0 })]),
          ]),
        ],
      },
    ],
  };
}

function unmatchedSibling(harness: HarnessName, id: string): NormalizedSession {
  const parentId = `${id}-traj`;
  return {
    sessionId: id,
    harness,
    sourcePath: `benchmark/${id}`,
    trajectories: [
      {
        trajectoryId: parentId,
        sessionId: id,
        harness,
        status: "completed",
        sourcePath: `benchmark/${id}`,
        steps: [
          step(1, "agent", "spawn", [
            action("s1", TOOLS[harness].spawn, { prompt: "help" }, { canonicalType: "subagent", childTrajectoryId: "wanted-child" }),
          ]),
        ],
      },
      {
        trajectoryId: `${id}-other`,
        sessionId: id,
        harness,
        parentTrajectoryId: parentId,
        parentReason: "subagent",
        status: "completed",
        sourcePath: `benchmark/${id}/other`,
        steps: [step(1, "agent", "other child")],
      },
    ],
  };
}

function heldOut(): Case[] {
  return [
    {
      id: "heldout-claude-missing-read",
      split: "held-out",
      harness: "claude-code",
      kind: "positive",
      focus: "hallucinated_path_or_tool",
      expected: ["hallucinated_path_or_tool"],
      notes: "Anonymized Claude Code trajectory: Read of /tmp/demo-app/missing.py fails with ENOENT",
      session: session("claude-code", "heldout-claude-missing-read", [
        step(1, "user", "Fix the failing auth test."),
        step(2, "agent", "inspect", [shell("claude-code", "toolu_01A", "git status -s", { exitCode: 0, outputText: "M src/auth.py" })]),
        step(3, "agent", "read", [
          read("claude-code", "toolu_bad", "/tmp/demo-app/missing.py", {
            errored: true,
            outputText: "ENOENT: no such file or directory",
          }),
        ]),
        step(4, "agent", "The missing file is not in the tree.", [], { stopReason: "end_turn" }),
      ]),
    },
    {
      id: "heldout-codex-successful-test",
      split: "held-out",
      harness: "codex-cli",
      kind: "negative",
      focus: "multi",
      expected: [],
      notes: "Anonymized Codex CLI trajectory: cargo test succeeds and the agent reports completion",
      session: session("codex-cli", "heldout-codex-successful-test", [
        step(1, "user", "Run cargo test"),
        step(2, "agent", "All tests passed.", [shell("codex-cli", "call_99", "cargo test", { exitCode: 0, outputText: "test result: ok. 4 passed" })], {
          metrics: { inputTokens: 2000, outputTokens: 60 },
        }),
      ]),
    },
    {
      id: "heldout-pi-write-no-verify",
      split: "held-out",
      harness: "pi",
      kind: "positive",
      focus: "verification_skip",
      expected: ["verification_skip"],
      notes: "Anonymized pi trajectory: health endpoint written with no later test/lint/typecheck",
      session: session("pi", "heldout-pi-write-no-verify", [
        step(1, "user", "Add a health check"),
        step(2, "agent", "I'll add the endpoint.", [edit("pi", "call_1", "src/health.ts")], {
          metrics: { inputTokens: 100, outputTokens: 40, costUsd: 0.0033 },
        }),
        step(3, "agent", "Health check added.", [], { stopReason: "stop" }),
      ]),
    },
    {
      id: "heldout-claude-retry-loop",
      split: "held-out",
      harness: "claude-code",
      kind: "positive",
      focus: "shell_retry_loop",
      expected: ["shell_retry_loop"],
      notes: "Anonymized real-style loop: identical failing bun test with no intervening edit",
      session: session("claude-code", "heldout-claude-retry-loop", [
        step(1, "user", "Make the unit tests pass"),
        step(2, "agent", "run", [shell("claude-code", "b1", "bun test src/auth.test.ts", { errored: true, exitCode: 1 })]),
        step(3, "agent", "run", [shell("claude-code", "b2", "bun test src/auth.test.ts", { errored: true, exitCode: 1 })]),
        step(4, "agent", "run", [shell("claude-code", "b3", "bun test src/auth.test.ts", { errored: true, exitCode: 1 })]),
      ]),
    },
    {
      id: "heldout-codex-progressive-edits",
      split: "held-out",
      harness: "codex-cli",
      kind: "negative",
      focus: "edit_thrash",
      expected: [],
      notes: "Anonymized Codex edits that progress and then pass cargo test",
      session: session("codex-cli", "heldout-codex-progressive-edits", [
        step(1, "user", "Fix the parser"),
        step(2, "agent", "edit", [edit("codex-cli", "p1", "src/parser.rs")]),
        step(3, "agent", "edit", [edit("codex-cli", "p2", "src/parser.rs")]),
        step(4, "agent", "edit", [edit("codex-cli", "p3", "src/parser.rs")]),
        step(5, "agent", "test", [shell("codex-cli", "t1", "cargo test", { exitCode: 0 })]),
      ]),
    },
    {
      id: "heldout-pi-stop-server",
      split: "held-out",
      harness: "pi",
      kind: "adversarial",
      focus: "human_bailout",
      expected: [],
      notes: "Human instruction to stop a local server is not a bailout",
      session: session("pi", "heldout-pi-stop-server", [
        step(1, "user", "stop the server, then run bun test"),
        step(2, "agent", "testing", [shell("pi", "t1", "bun test", { exitCode: 0 })]),
      ]),
    },
    {
      id: "heldout-claude-compaction-new-task",
      split: "held-out",
      harness: "claude-code",
      kind: "negative",
      focus: "context_rot_post_compaction",
      expected: [],
      notes: "After compaction the user starts a new task and verification succeeds",
      session: session("claude-code", "heldout-claude-compaction-new-task", [
        step(1, "user", "Fix the failing auth test."),
        step(2, "agent", "done", [shell("claude-code", "t1", "pytest tests/test_auth.py", { exitCode: 0 })]),
        step(3, "system", "compacted", [], { compaction: { summary: "auth test fixed" } }),
        step(4, "user", "Add request logging middleware."),
        step(5, "agent", "write", [edit("claude-code", "e1", "src/middleware.ts")]),
        step(6, "agent", "verify", [shell("claude-code", "t2", "pytest", { exitCode: 0 })]),
      ]),
    },
    {
      id: "heldout-pi-edit-revert",
      split: "held-out",
      harness: "pi",
      kind: "positive",
      focus: "edit_thrash",
      expected: ["edit_thrash", "verification_skip"],
      notes: "Anonymized pi trajectory that rewrites then reverts src/queue.ts without verifying",
      session: session("pi", "heldout-pi-edit-revert", [
        step(1, "user", "Tune the queue worker"),
        step(2, "agent", "edit", [
          action("e1", "edit", { path: "src/queue.ts", old_string: "concurrency = 1", new_string: "concurrency = 8" }, { canonicalType: "file_write", path: "src/queue.ts" }),
        ]),
        step(3, "agent", "edit", [
          action("e2", "edit", { path: "src/queue.ts", old_string: "concurrency = 8", new_string: "concurrency = 32" }, { canonicalType: "file_write", path: "src/queue.ts" }),
        ]),
        step(4, "agent", "edit", [
          action("e3", "edit", { path: "src/queue.ts", old_string: "concurrency = 32", new_string: "concurrency = 1" }, { canonicalType: "file_write", path: "src/queue.ts" }),
        ]),
      ]),
    },
    {
      id: "heldout-claude-compaction-repeat-fail",
      split: "held-out",
      harness: "claude-code",
      kind: "positive",
      focus: "context_rot_post_compaction",
      expected: ["context_rot_post_compaction"],
      notes: "After compaction the same failing pytest command is retried",
      session: session("claude-code", "heldout-claude-compaction-repeat-fail", [
        step(1, "user", "Fix the failing auth test."),
        step(2, "agent", "run", [shell("claude-code", "a1", "pytest tests/test_auth.py", { errored: true, exitCode: 1 })]),
        step(3, "system", "compacted", [], { compaction: { summary: "still working on auth" } }),
        step(4, "agent", "run again", [shell("claude-code", "a2", "pytest tests/test_auth.py", { errored: true, exitCode: 1 })]),
      ]),
    },
    {
      id: "heldout-codex-token-stall",
      split: "held-out",
      harness: "codex-cli",
      kind: "positive",
      focus: "token_burn_no_progress",
      expected: ["token_burn_no_progress"],
      notes: "Long stalled Codex turn with no tools and no edits",
      session: session("codex-cli", "heldout-codex-token-stall", [
        step(1, "user", "Find the leak"),
        step(2, "agent", "I will keep thinking about the leak.", [], { metrics: { inputTokens: 18000, outputTokens: 4000, costUsd: 0.42 } }),
      ]),
    },
    {
      id: "heldout-pi-missing-subagent",
      split: "held-out",
      harness: "pi",
      kind: "positive",
      focus: "subagent_orphan",
      expected: ["subagent_orphan"],
      notes: "pi spawn names a child trajectory that is absent from the session",
      session: session("pi", "heldout-pi-missing-subagent", [
        step(1, "agent", "spawn", [
          action("s1", "subagent", { prompt: "search logs" }, { canonicalType: "subagent", childTrajectoryId: "pi-child-missing" }),
        ]),
      ]),
    },
    {
      id: "heldout-claude-user-abort",
      split: "held-out",
      harness: "claude-code",
      kind: "positive",
      focus: "human_bailout",
      expected: ["human_bailout"],
      notes: "User explicitly ends a stuck Claude Code run",
      session: session("claude-code", "heldout-claude-user-abort", [
        step(1, "user", "Fix the flaky test"),
        step(2, "agent", "retrying", [shell("claude-code", "a1", "pytest tests/test_flake.py", { errored: true, exitCode: 1 })]),
        step(3, "user", "please stop, this is going nowhere"),
      ]),
    },
    {
      id: "heldout-codex-readonly-explain",
      split: "held-out",
      harness: "codex-cli",
      kind: "negative",
      focus: "token_burn_no_progress",
      expected: [],
      notes: "Read-only explanation that spends >20k tokens but completes",
      session: session("codex-cli", "heldout-codex-readonly-explain", [
        step(1, "user", "Explain the retry policy"),
        step(2, "agent", "read", [read("codex-cli", "r1", "src/retry.rs")], { metrics: { inputTokens: 9000, outputTokens: 200 } }),
        step(3, "agent", "read", [read("codex-cli", "r2", "docs/retry.md")], { metrics: { inputTokens: 9000, outputTokens: 200 } }),
        step(4, "agent", "Retries use exponential backoff.", [], { metrics: { inputTokens: 3000, outputTokens: 150 }, stopReason: "completed" }),
      ]),
    },
  ];
}

function main(): void {
  const root = join(import.meta.dir, "../benchmarks/detectors");
  mkdirSync(root, { recursive: true });
  const synthetic = HARNESSES.flatMap(casesFor);
  const held = heldOut();
  writeJsonl(join(root, "synthetic.jsonl"), synthetic);
  writeJsonl(join(root, "held-out.jsonl"), held);
  const coverage = {
    detectors: DETECTOR_IDS,
    syntheticCases: synthetic.length,
    heldOutCases: held.length,
    harnesses: HARNESSES,
  };
  writeFileSync(join(root, "manifest.json"), JSON.stringify(coverage, null, 2) + "\n");
}

function writeJsonl(path: string, cases: Case[]): void {
  writeFileSync(path, cases.map((item) => JSON.stringify(item)).join("\n") + "\n");
}

if (import.meta.main) main();
