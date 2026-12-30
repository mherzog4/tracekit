import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
import { action, makeSession, step } from "./helpers";

describe("pure detectors", () => {
  test("detector modules do not import effect", () => {
    const dir = join(import.meta.dir, "../src/detectors");
    for (const name of readdirSync(dir)) {
      if (!name.endsWith("")) continue;
      const source = readFileSync(join(dir, name), "utf8");
      expect(source.includes('from "effect"') || source.includes("from 'effect'")).toBe(false);
    }
    expect(DETECTORS.map((detector) => detector.id).sort()).toEqual([...DETECTOR_IDS].sort());
  });

  test("shell_retry_loop", () => {
    const session = makeSession({
      steps: [
        step(1, "user", "run tests"),
        step(2, "agent", "retry", [action("a1", "Bash", { command: "pytest" }, { errored: true, canonicalType: "shell_command" })]),
        step(3, "agent", "retry", [action("a2", "Bash", { command: "pytest" }, { errored: true, canonicalType: "shell_command" })]),
        step(4, "agent", "retry", [action("a3", "Bash", { command: "pytest" }, { errored: true, canonicalType: "shell_command" })]),
      ],
    });
    const findings = detectShellRetryLoop(session);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.detector).toBe("shell_retry_loop");
  });

  test("edit_thrash", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "edit", [action("a1", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(2, "agent", "edit", [action("a2", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
        step(3, "agent", "edit", [action("a3", "Edit", { path: "src/a" }, { canonicalType: "file_write" })]),
      ],
    });
    expect(detectEditThrash(session)).toHaveLength(1);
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

  test("token_burn_no_progress", () => {
    const session = makeSession({
      steps: [
        step(1, "agent", "thinking", [], { metrics: { inputTokens: 15000, outputTokens: 6000 } }),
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

  test("human_bailout", () => {
    const session = makeSession({
      steps: [step(1, "user", "please stop, this is going nowhere")],
    });
    expect(detectHumanBailout(session)).toHaveLength(1);
  });

  test("runDetectors returns structured findings", () => {
    const session = makeSession({
      steps: [step(1, "user", "abort")],
    });
    const findings = runDetectors(session);
    expect(findings[0]?.severity).toBeDefined();
    expect(findings[0]?.evidence.length).toBeGreaterThan(0);
  });
});
