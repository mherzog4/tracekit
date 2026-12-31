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
