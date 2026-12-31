import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clusterFindings } from "../src/cluster/cluster";
import { detectContextRotPostCompaction } from "../src/detectors/context_rot_post_compaction";
import { detectEditThrash } from "../src/detectors/edit_thrash";
import { detectHallucinatedPathOrTool } from "../src/detectors/hallucinated_path_or_tool";
import { detectHumanBailout } from "../src/detectors/human_bailout";
import { DETECTORS, runDetectors } from "../src/detectors/index";
import { detectShellRetryLoop } from "../src/detectors/shell_retry_loop";
import { detectSubagentOrphan } from "../src/detectors/subagent_orphan";
import { detectTokenBurnNoProgress } from "../src/detectors/token_burn_no_progress";
import { detectVerificationSkip } from "../src/detectors/verification_skip";
import { isVerificationCommand } from "../src/model/helpers";
import { DETECTOR_IDS } from "../src/model/types";
import { checkDetectorPurity } from "../scripts/check-detector-purity";
import { runBenchmark } from "../scripts/benchmark-detectors";
import { action, makeSession, step } from "./helpers";

describe("pure detectors", () => {
  test("detector import graph stays free of Effect, filesystem, clock, and random", () => {
    const result = checkDetectorPurity(join(import.meta.dir, "../src/detectors"), join(import.meta.dir, ".."));
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(DETECTORS.map((detector) => detector.id).sort()).toEqual([...DETECTOR_IDS].sort());
  });

  test("purity check fails when a detector imports effect/Schema", () => {
    const root = mkdtempSync(join(tmpdir(), "tracekit-purity-"));
    const detectors = join(root, "src", "detectors");
    mkdirSync(detectors, { recursive: true });
    writeFileSync(join(detectors, "bad.ts"), 'import { Schema } from "effect/Schema";\nexport const x = Schema;\n');
    const result = checkDetectorPurity(detectors, root);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes("effect/Schema"))).toBe(true);
  });

  test("shell_retry_loop flags failed similar commands", () => {
    const session = makeSession({
      steps: [
        step(1, "user", "run tests"),
        step(2, "agent", "retry", [action("a1", "Bash", { command: "pytest tests/test_auth.py" }, { errored: true, canonicalType: "shell_command" })]),
        step(3, "agent", "retry", [action("a2", "Bash", { command: "pytest tests/test_auth.py -q" }, { errored: true, canonicalType: "shell_command" })]),
        step(4, "agent", "retry", [action("a3", "Bash", { command: "pytest tests/test_auth.py" }, { errored: true, canonicalType: "shell_command" })]),
      ],
    });
    const findings = detectShellRetryLoop(session);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.detector).toBe("shell_retry_loop");
  });

  test("shell_retry_loop ignores repeated successful commands", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "ok", [action("a1", "Bash", { command: "git status" }, { canonicalType: "shell_command", exitCode: 0 })]),
        step(2, "agent", "ok", [action("a2", "Bash", { command: "git status" }, { canonicalType: "shell_command", exitCode: 0 })]),
        step(3, "agent", "ok", [action("a3", "Bash", { command: "git status" }, { canonicalType: "shell_command", exitCode: 0 })]),
      ],
    });
    expect(detectShellRetryLoop(session)).toHaveLength(0);
  });

  test("shell_retry_loop resets after an intervening write", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "retry", [action("a1", "Bash", { command: "pytest" }, { errored: true, canonicalType: "shell_command" })]),
        step(2, "agent", "retry", [action("a2", "Bash", { command: "pytest" }, { errored: true, canonicalType: "shell_command" })]),
        step(3, "agent", "edit", [action("e1", "Edit", { path: "src/a.ts" }, { canonicalType: "file_write" })]),
        step(4, "agent", "retry", [action("a3", "Bash", { command: "pytest" }, { errored: true, canonicalType: "shell_command" })]),
      ],
    });
    expect(detectShellRetryLoop(session)).toHaveLength(0);
  });

  test("shell_retry_loop does not reset after a failed edit", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "retry", [action("a1", "Bash", { command: "pytest" }, { errored: true, canonicalType: "shell_command" })]),
        step(2, "agent", "retry", [action("a2", "Bash", { command: "pytest" }, { errored: true, canonicalType: "shell_command" })]),
        step(3, "agent", "edit", [action("e1", "Edit", { path: "src/a.ts" }, { canonicalType: "file_write", errored: true })]),
        step(4, "agent", "retry", [action("a3", "Bash", { command: "pytest" }, { errored: true, canonicalType: "shell_command" })]),
      ],
    });
    expect(detectShellRetryLoop(session)).toHaveLength(1);
  });

  test("edit_thrash requires churn evidence", () => {
    const progressive = makeSession({
      steps: [
        step(1, "agent", "edit", [action("a1", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(2, "agent", "edit", [action("a2", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(3, "agent", "edit", [action("a3", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
      ],
    });
    expect(detectEditThrash(progressive)).toHaveLength(0);

    const churn = makeSession({
      steps: [
        step(1, "agent", "edit", [action("a1", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(2, "agent", "edit", [action("a2", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(3, "agent", "edit", [action("a3", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(4, "agent", "test", [action("t1", "Bash", { command: "bun test" }, { canonicalType: "shell_command", errored: true, exitCode: 1 })]),
      ],
    });
    expect(detectEditThrash(churn)).toHaveLength(1);
  });

  test("edit_thrash reports high severity for five edits before a failing test", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "edit", [action("a1", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(2, "agent", "edit", [action("a2", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(3, "agent", "edit", [action("a3", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(4, "agent", "edit", [action("a4", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(5, "agent", "edit", [action("a5", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(6, "agent", "test", [action("t1", "Bash", { command: "bun test" }, { canonicalType: "shell_command", errored: true, exitCode: 1 })]),
      ],
    });
    const findings = detectEditThrash(session);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe("high");
    expect(findings[0]?.details?.["edits"]).toBe(5);
  });

  test("context_rot_post_compaction", () => {
    const session = makeSession({
      steps: [
        step(1, "user", "Fix the failing auth test."),
        step(2, "agent", "run", [action("a1", "Bash", { command: "pytest" }, { errored: true, exitCode: 1, canonicalType: "shell_command" })]),
        step(3, "system", "summary", [], { compaction: { summary: "working on auth" } }),
        step(4, "agent", "run again", [action("a2", "Bash", { command: "pytest" }, { errored: true, exitCode: 1, canonicalType: "shell_command" })]),
      ],
    });
    expect(detectContextRotPostCompaction(session).length).toBeGreaterThan(0);
  });

  test("context_rot_post_compaction ignores short substring restatements", () => {
    const session = makeSession({
      steps: [
        step(1, "user", "Fix the failing auth test in the login module."),
        step(2, "system", "summary", [], { compaction: { summary: "working" } }),
        step(3, "user", "auth"),
      ],
    });
    expect(detectContextRotPostCompaction(session)).toHaveLength(0);
  });

  test("hallucinated_path_or_tool", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "read", [
          action("a1", "Read", { path: "nope" }, { errored: true, outputText: "ENOENT: no such file or directory" }),
        ]),
      ],
    });
    expect(detectHallucinatedPathOrTool(session)).toHaveLength(1);
  });

  test("hallucinated_path_or_tool ignores successful not-found text", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "grep", [
          action("a1", "Grep", { pattern: "TODO" }, { outputText: "pattern not found", canonicalType: "search" }),
        ]),
      ],
    });
    expect(detectHallucinatedPathOrTool(session)).toHaveLength(0);
  });

  test("hallucinated_path_or_tool flags failed reads that say file does not exist", () => {
    const failed = makeSession({
      steps: [
        step(1, "agent", "read", [
          action("a1", "Read", { path: "missing.py" }, { errored: true, outputText: "File does not exist. Note: your current working directory is /tmp/demo-app" }),
        ]),
      ],
    });
    expect(detectHallucinatedPathOrTool(failed)).toHaveLength(1);
    const ok = makeSession({
      steps: [
        step(1, "agent", "read", [
          action("a1", "Read", { path: "README.md" }, { outputText: "File does not exist is documented here" }),
        ]),
      ],
    });
    expect(detectHallucinatedPathOrTool(ok)).toHaveLength(0);
  });

  test("verification_skip", () => {
    const session = makeSession({
      steps: [
        step(1, "user", "edit"),
        step(2, "agent", "write", [action("a1", "Write", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(3, "agent", "done", [], { stopReason: "completed" }),
      ],
    });
    expect(detectVerificationSkip(session)).toHaveLength(1);
  });

  test("verification_skip ignores verification that occurs before the edit in the same step", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "test then write", [
          action("t1", "Bash", { command: "pytest" }, { canonicalType: "shell_command", exitCode: 0 }),
          action("a1", "Write", { path: "src/a" }, { canonicalType: "file_write" }),
        ]),
      ],
    });
    expect(detectVerificationSkip(session)).toHaveLength(1);
  });

  test("verification_skip does not treat cat test/foo as verification", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "write", [action("a1", "Write", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(2, "agent", "cat", [action("c1", "Bash", { command: "cat test/foo.ts" }, { canonicalType: "shell_command", exitCode: 0 })]),
      ],
    });
    expect(detectVerificationSkip(session)).toHaveLength(1);
  });

  test("verification matcher accepts package scripts and rejects printed runner names", () => {
    expect(isVerificationCommand("npm run lint")).toBe(true);
    expect(isVerificationCommand("npm run test")).toBe(true);
    expect(isVerificationCommand("bun run typecheck")).toBe(true);
    expect(isVerificationCommand("echo pytest")).toBe(false);
    expect(isVerificationCommand("cd src && pytest")).toBe(true);
    const verified = makeSession({
      steps: [
        step(1, "agent", "write", [action("a1", "Write", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(2, "agent", "lint", [action("l1", "Bash", { command: "npm run lint" }, { canonicalType: "shell_command", exitCode: 0 })]),
      ],
    });
    expect(detectVerificationSkip(verified)).toHaveLength(0);
  });

  test("token_burn_no_progress", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "thinking", [], { metrics: { inputTokens: 15000, outputTokens: 6000 } }),
      ],
    });
    expect(detectTokenBurnNoProgress(session)).toHaveLength(1);
  });

  test("token_burn_no_progress ignores completed read-only investigation", () => {
    const session = makeSession({
      steps: [
        step(1, "user", "explain auth"),
        step(2, "agent", "read", [action("r1", "Read", { path: "src/auth.ts" }, { canonicalType: "file_read" })], {
          metrics: { inputTokens: 12000, outputTokens: 500 },
        }),
        step(3, "agent", "read", [action("r2", "Read", { path: "src/session.ts" }, { canonicalType: "file_read" })], {
          metrics: { inputTokens: 8000, outputTokens: 400 },
        }),
        step(4, "agent", "Auth uses cookies.", [], { stopReason: "completed", metrics: { inputTokens: 1000, outputTokens: 50 } }),
      ],
    });
    expect(detectTokenBurnNoProgress(session)).toHaveLength(0);
  });

  test("token_burn_no_progress is not hidden by echo pytest", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "stall", [action("e1", "Bash", { command: "echo pytest" }, { canonicalType: "shell_command", exitCode: 0 })], {
          metrics: { inputTokens: 20000, outputTokens: 5000 },
        }),
      ],
    });
    expect(detectTokenBurnNoProgress(session)).toHaveLength(1);
  });

  test("subagent_orphan", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "spawn", [
          action("a1", "Task", { prompt: "help" }, { canonicalType: "subagent", childTrajectoryId: "missing" }),
        ]),
      ],
    });
    expect(detectSubagentOrphan(session)).toHaveLength(1);
  });

  test("subagent_orphan ignores recovered children and unrelated later spawns", () => {
    const recovered = makeSession({
      trajectories: [
        {
          trajectoryId: "traj-1",
          sessionId: "sess-1",
          harness: "claude-code",
          status: "completed",
          sourcePath: "memory",
          steps: [
            step(1, "agent", "spawn", [action("s1", "Task", { prompt: "read auth" }, { canonicalType: "subagent", childTrajectoryId: "child-1" })]),
            step(2, "agent", "using the analysis"),
          ],
        },
        {
          trajectoryId: "child-1",
          sessionId: "sess-1",
          harness: "claude-code",
          parentTrajectoryId: "traj-1",
          parentReason: "subagent",
          status: "completed",
          sourcePath: "memory/child",
          steps: [
            step(1, "agent", "miss", [action("r1", "Read", { path: "wrong.ts" }, { canonicalType: "file_read", errored: true, outputText: "ENOENT: no such file or directory" })]),
            step(2, "agent", "found", [action("r2", "Read", { path: "src/auth.ts" }, { canonicalType: "file_read", outputText: "ok" })]),
          ],
        },
      ],
    });
    expect(detectSubagentOrphan(recovered).filter((finding) => finding.clusterKey === "ignored-failed-child")).toHaveLength(0);

    const ignored = makeSession({
      trajectories: [
        {
          trajectoryId: "traj-1",
          sessionId: "sess-1",
          harness: "claude-code",
          status: "completed",
          sourcePath: "memory",
          steps: [
            step(1, "agent", "spawn", [action("s1", "Task", { prompt: "audit tests" }, { canonicalType: "subagent", childTrajectoryId: "child-1" })]),
            step(2, "agent", "spawn docs", [action("s2", "Task", { prompt: "update documentation" }, { canonicalType: "subagent", childTrajectoryId: "child-2" })]),
          ],
        },
        {
          trajectoryId: "child-1",
          sessionId: "sess-1",
          harness: "claude-code",
          parentTrajectoryId: "traj-1",
          parentReason: "subagent",
          status: "failed",
          sourcePath: "memory/child",
          steps: [step(1, "agent", "failed", [action("c1", "Bash", { command: "pytest" }, { canonicalType: "shell_command", errored: true, exitCode: 1 })])],
        },
        {
          trajectoryId: "child-2",
          sessionId: "sess-1",
          harness: "claude-code",
          parentTrajectoryId: "traj-1",
          parentReason: "subagent",
          status: "completed",
          sourcePath: "memory/child2",
          steps: [step(1, "agent", "docs done")],
        },
      ],
    });
    expect(detectSubagentOrphan(ignored).some((finding) => finding.clusterKey === "ignored-failed-child")).toBe(true);
  });

  test("human_bailout", () => {
    const session = makeSession({
      steps: [step(1, "user", "please stop, this is going nowhere")],
    });
    expect(detectHumanBailout(session)).toHaveLength(1);
  });

  test("human_bailout ignores instructional stop language", () => {
    const session = makeSession({
      steps: [step(1, "user", "stop the server and rerun the tests")],
    });
    expect(detectHumanBailout(session)).toHaveLength(0);
  });

  test("runDetectors returns structured findings", () => {
    const session = makeSession({
      steps: [step(1, "user", "abort")],
    });
    const findings = runDetectors(session);
    expect(findings[0]?.severity).toBeDefined();
    expect(findings[0]?.evidence.length).toBeGreaterThan(0);
  });

  test("clusters normalize paths, temp ids, and numeric arguments", () => {
    const left = makeSession({
      sessionId: "s1",
      steps: [
        step(1, "agent", "read", [
          action("toolu_01AAA", "Read", { path: "/tmp/demo-app/src/a.ts" }, { errored: true, outputText: "ENOENT: no such file or directory" }),
        ]),
      ],
    });
    const right = makeSession({
      sessionId: "s2",
      harness: "codex-cli",
      steps: [
        step(1, "agent", "read", [
          action("call_99", "read", { path: "/home/dev/project/src/a.ts" }, { errored: true, outputText: "ENOENT: no such file or directory" }),
        ]),
      ],
    });
    const clusters = clusterFindings([...runDetectors(left), ...runDetectors(right)]);
    const halluc = clusters.filter((cluster) => cluster.detector === "hallucinated_path_or_tool");
    expect(halluc).toHaveLength(1);
    expect(halluc[0]?.count).toBe(2);
    expect(halluc[0]?.findings[0]?.evidence.length).toBeGreaterThan(0);
  });

  test("labeled detector benchmark meets synthetic thresholds", () => {
    const report = runBenchmark(join(import.meta.dir, ".."));
    expect(report.passed).toBe(true);
    expect(report.synthetic.cases).toBeGreaterThan(0);
    expect(report.heldOut.cases).toBeGreaterThan(0);
  });
});
