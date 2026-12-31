import { describe, expect, test } from "bun:test";
import { parseClaudeCodeSession } from "../src/adapters/claude-code";
import { parseCodexSession } from "../src/adapters/codex-cli";
import { parsePiSession } from "../src/adapters/pi";
import { buildReport } from "../src/report/report";
import { DEFAULT_PRICE_TABLE } from "../src/report/prices";
import { makeSession, step } from "./helpers";
import { readFixture } from "./helpers";

describe("wasted tokens and costs", () => {
  test("reports tokens and costs across all three harnesses", async () => {
    const claude = parseClaudeCodeSession({
      sessionPath: "sess-cc-1.jsonl",
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
    });
    const codex = parseCodexSession({
      path: "rollout.jsonl",
      text: await readFixture("codex-cli", "rollout-2026-10-30T11-00-00-cx-1.jsonl"),
    });
    const pi = parsePiSession({
      path: "pi.jsonl",
      text: await readFixture("pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"),
    });
    const report = buildReport([claude, codex, pi], "2026-10-30T00:00:00Z");
    expect(report.waste.by_harness.map((bucket) => bucket.key).sort()).toEqual(
      ["claude-code", "codex-cli", "pi"].filter((harness) =>
        report.findings.some((finding) => {
          const session = [claude, codex, pi].find((item) => item.sessionId === finding.sessionId);
          return session?.harness === harness;
        }),
      ).sort(),
    );
    expect(report.waste.totals.wasted_tokens).toBeGreaterThanOrEqual(0);
    expect(report.waste.price_table_version).toBe(DEFAULT_PRICE_TABLE.version);
    const piBucket = report.waste.by_harness.find((bucket) => bucket.key === "pi");
    if (piBucket) {
      expect(piBucket.cost.reported_usd + piBucket.cost.estimated_usd + piBucket.cost.unknown_tokens).toBeGreaterThan(0);
    }
    const claudeBucket = report.waste.by_harness.find((bucket) => bucket.key === "claude-code");
    if (claudeBucket && claudeBucket.wasted_tokens > 0) {
      expect(claudeBucket.cost.estimated_usd).toBeGreaterThan(0);
    }
  });

  test("does not treat unknown cost as zero and does not double-count overlapping steps", () => {
    const session = makeSession({
      trajectories: [
        {
          trajectoryId: "traj-1",
          sessionId: "sess-1",
          harness: "claude-code",
          model: "unknown-model-xyz",
          steps: [
            step(1, "user", "go"),
            step(2, "agent", "retry", [], { metrics: { inputTokens: 100, outputTokens: 20 } }),
            step(3, "agent", "retry", [], { metrics: { inputTokens: 100, outputTokens: 20 } }),
            step(4, "agent", "retry", [], { metrics: { inputTokens: 100, outputTokens: 20 } }),
          ],
          status: "completed",
          sourcePath: "memory",
        },
      ],
    });
    session.trajectories[0]!.steps[1]!.actions = [
      {
        actionId: "a1",
        name: "Bash",
        arguments: { command: "pytest" },
        outputText: "fail",
        errored: true,
        command: "pytest",
        canonicalType: "shell_command",
      },
    ];
    session.trajectories[0]!.steps[2]!.actions = session.trajectories[0]!.steps[1]!.actions.map((action) => ({
      ...action,
      actionId: "a2",
    }));
    session.trajectories[0]!.steps[3]!.actions = session.trajectories[0]!.steps[1]!.actions.map((action) => ({
      ...action,
      actionId: "a3",
    }));
    const report = buildReport([session], "2026-10-30T00:00:00Z");
    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.waste.totals.cost.unknown_steps).toBeGreaterThan(0);
    expect(report.waste.totals.cost.known_usd).toBe(0);
    const unique = new Set(report.findings.flatMap((finding) => finding.stepIds));
    expect(report.waste.totals.wasted_tokens).toBe(unique.size * 120);
  });

  test("copied fork prefixes are not counted twice", () => {
    const session = makeSession({
      sessionId: "fork-sess",
      trajectories: [
        {
          trajectoryId: "fork-sess",
          sessionId: "fork-sess",
          harness: "pi",
          model: "claude-sonnet-4-5",
          steps: [
            step(1, "agent", "one", [], {
              metrics: { inputTokens: 50, outputTokens: 10, costUsd: 0.01, costSource: "reported" },
            }),
          ],
          status: "cancelled",
          sourcePath: "memory",
        },
        {
          trajectoryId: "fork-sess#fork-1",
          sessionId: "fork-sess",
          harness: "pi",
          model: "claude-sonnet-4-5",
          parentTrajectoryId: "fork-sess",
          parentReason: "fork",
          steps: [
            step(1, "agent", "one", [], {
              metrics: { inputTokens: 50, outputTokens: 10, costUsd: 0.01, costSource: "reported" },
              originalTrajectoryId: "fork-sess",
              originalTrajectoryReason: "fork",
            }),
          ],
          status: "cancelled",
          sourcePath: "memory",
        },
      ],
    });
    const report = buildReport([session], "2026-10-30T00:00:00Z");
    expect(report.waste.totals.wasted_tokens).toBe(60);
    expect(report.waste.totals.cost.reported_usd).toBeCloseTo(0.01);
  });

  test("fork-only findings resolve copied steps to the original trajectory", () => {
    const session = makeSession({
      sessionId: "fork-only",
      trajectories: [
        {
          trajectoryId: "fork-only",
          sessionId: "fork-only",
          harness: "pi",
          model: "claude-sonnet-4-5",
          steps: [
            step(1, "agent", "edit", [], {
              metrics: { inputTokens: 40, outputTokens: 10, costUsd: 0.02, costSource: "reported" },
              eventIds: ["e1"],
            }),
            step(2, "agent", "verified", [], { stopReason: "completed" }),
          ],
          status: "completed",
          sourcePath: "memory",
        },
        {
          trajectoryId: "fork-only#fork-1",
          sessionId: "fork-only",
          harness: "pi",
          model: "claude-sonnet-4-5",
          parentTrajectoryId: "fork-only",
          parentReason: "fork",
          steps: [
            step(1, "agent", "edit", [
              {
                actionId: "w1",
                name: "Write",
                arguments: { path: "src/a.ts" },
                outputText: "ok",
                errored: false,
                canonicalType: "file_write",
                path: "src/a.ts",
              },
            ], {
              metrics: { inputTokens: 40, outputTokens: 10, costUsd: 0.02, costSource: "reported" },
              eventIds: ["e1"],
              originalTrajectoryId: "fork-only",
              originalTrajectoryReason: "fork",
              stopReason: "completed",
            }),
          ],
          status: "completed",
          sourcePath: "memory",
        },
      ],
    });
    const report = buildReport([session], "2026-10-30T00:00:00Z");
    expect(report.findings.some((finding) => finding.detector === "verification_skip")).toBe(true);
    expect(report.waste.totals.wasted_tokens).toBe(50);
    expect(report.waste.totals.cost.reported_usd).toBeCloseTo(0.02);
  });

  test("model buckets follow the step model after a switch", () => {
    const session = makeSession({
      trajectories: [
        {
          trajectoryId: "traj-1",
          sessionId: "sess-1",
          harness: "claude-code",
          model: "claude-opus-4",
          steps: [
            step(1, "user", "go"),
            step(2, "agent", "retry", [
              {
                actionId: "a1",
                name: "Bash",
                arguments: { command: "pytest" },
                outputText: "fail",
                errored: true,
                command: "pytest",
                canonicalType: "shell_command",
              },
            ], { model: "claude-sonnet-4-5", metrics: { inputTokens: 100, outputTokens: 20 } }),
            step(3, "agent", "retry", [
              {
                actionId: "a2",
                name: "Bash",
                arguments: { command: "pytest" },
                outputText: "fail",
                errored: true,
                command: "pytest",
                canonicalType: "shell_command",
              },
            ], { model: "claude-sonnet-4-5", metrics: { inputTokens: 100, outputTokens: 20 } }),
            step(4, "agent", "retry", [
              {
                actionId: "a3",
                name: "Bash",
                arguments: { command: "pytest" },
                outputText: "fail",
                errored: true,
                command: "pytest",
                canonicalType: "shell_command",
              },
            ], { model: "claude-opus-4", metrics: { inputTokens: 100, outputTokens: 20 } }),
          ],
          status: "completed",
          sourcePath: "memory",
        },
      ],
    });
    const report = buildReport([session], "2026-10-30T00:00:00Z");
    const sonnet = report.waste.by_model.find((bucket) => bucket.key === "claude-sonnet-4-5");
    const opus = report.waste.by_model.find((bucket) => bucket.key === "claude-opus-4");
    expect(sonnet?.wasted_tokens).toBe(240);
    expect(opus?.wasted_tokens).toBe(120);
  });
});
