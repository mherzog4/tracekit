import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseClaudeCodeSession } from "../src/adapters/claude-code";
import { parsePiSession } from "../src/adapters/pi";
import { runDetectors } from "../src/detectors/index";
import { sessionsToDpoJsonl, sessionsToDpoPairs } from "../src/export/dpo";
import { sessionsToEvalCases, sessionsToEvalJsonl } from "../src/export/evals";
import { evalCaseToHarborTask, writeHarborTasks } from "../src/export/harbor";
import { validateDpoJsonl, validateEvalJsonl, validateSftJsonl } from "../src/export/schema";
import { sessionsToSftExamples, sessionsToSftJsonl } from "../src/export/sft";
import { isNearDuplicate } from "../src/export/dedup";
import { redactJsonl, scanJsonl } from "../src/redact/redact";
import { action, FIXTURES, makeSession, readFixture, step } from "./helpers";

async function recoverSession() {
  return parsePiSession({
    path: join(FIXTURES, "pi", "2026-10-30T13-00-00-000Z_pi-recover.jsonl"),
    text: await readFixture("pi", "2026-10-30T13-00-00-000Z_pi-recover.jsonl"),
  });
}

describe("eval export", () => {
  test("emits versioned failure-centered cases with tool outputs and checks", async () => {
    const session = await recoverSession();
    const findings = runDetectors(session);
    expect(findings.some((finding) => finding.detector === "hallucinated_path_or_tool")).toBe(true);
    const jsonl = sessionsToEvalJsonl([session]);
    expect(validateEvalJsonl(jsonl).ok).toBe(true);
    const cases = sessionsToEvalCases([session]);
    expect(cases.length).toBeGreaterThan(0);
    const failure = cases.find((row) => row.kind === "failure");
    expect(failure?.schema_version).toBe("tracekit.eval.v1");
    expect(failure?.instruction).toContain("greeting.txt");
    expect(failure?.context.preceding_steps.some((message) => message.role === "user")).toBe(true);
    expect(failure?.messages.some((message) => message.role === "tool" && message.content.includes("ENOENT"))).toBe(true);
    expect(failure?.environment.hints.missing_paths).toContain("missing-setup.txt");
    expect(failure?.expected.checks.some((check) => check.kind === "file_equals" && check.path === "greeting.txt")).toBe(
      true,
    );
    expect(failure?.expected.gradable).toBe(true);
    expect(failure?.quality).toBeGreaterThanOrEqual(0);
    expect(failure?.quality).toBeLessThanOrEqual(1);
  });

  test("successful sessions emit replay cases and SFT examples", () => {
    const session = makeSession({
      sessionId: "sess-ok",
      trajectories: [
        {
          trajectoryId: "traj-ok",
          sessionId: "sess-ok",
          harness: "claude-code",
          status: "completed",
          sourcePath: "memory",
          steps: [
            step(1, "user", "Create greeting.txt containing hello-tracekit"),
            step(2, "agent", "Writing the file.", [
              action("w1", "Write", { path: "greeting.txt", content: "hello-tracekit\n" }, { canonicalType: "file_write" }),
            ]),
            step(3, "agent", "Verified.", [
              action("t1", "Bash", { command: "bun test" }, { canonicalType: "shell_command", outputText: "ok" }),
            ]),
          ],
        },
      ],
    });
    expect(runDetectors(session)).toEqual([]);
    const evals = sessionsToEvalCases([session]);
    expect(evals).toHaveLength(1);
    expect(evals[0]?.kind).toBe("success");
    expect(validateEvalJsonl(sessionsToEvalJsonl([session])).ok).toBe(true);
    const sft = sessionsToSftExamples([session]);
    expect(sft).toHaveLength(1);
    expect(validateSftJsonl(sessionsToSftJsonl([session])).ok).toBe(true);
    expect(sft[0]?.messages.some((message) => message.role === "tool")).toBe(true);
  });
});

describe("SFT and DPO export", () => {
  test("pairs a failing pi fork with the recovered continuation", async () => {
    const session = await recoverSession();
    const pairs = sessionsToDpoPairs([session], 0);
    expect(pairs.length).toBeGreaterThan(0);
    const pair = pairs[0]!;
    expect(pair.prompt.some((message) => message.role === "user")).toBe(true);
    expect(pair.rejected.some((message) => message.content.includes("ENOENT") || message.content.includes("missing"))).toBe(
      true,
    );
    expect(pair.chosen.some((message) => JSON.stringify(message).includes("greeting.txt"))).toBe(true);
    expect(pair.provenance.chosen_trajectory_id).toBeDefined();
    expect(pair.provenance.rejected_trajectory_id).toBeDefined();
    expect(validateDpoJsonl(sessionsToDpoJsonl([session], 0)).ok).toBe(true);
    expect(sessionsToDpoPairs([session], 0.99).every((row) => row.quality >= 0.99)).toBe(true);
  });

  test("builds a recovery pair when a trajectory fails and later recovers", () => {
    const session = makeSession({
      sessionId: "sess-recover",
      steps: [
        step(1, "user", "Create greeting.txt containing hello-tracekit"),
        step(2, "agent", "Trying a missing file.", [
          action(
            "r1",
            "Read",
            { path: "missing-setup.txt" },
            { errored: true, outputText: "ENOENT: no such file or directory", path: "missing-setup.txt" },
          ),
        ]),
        step(3, "agent", "Recovering.", [
          action("w1", "Write", { path: "greeting.txt", content: "hello-tracekit\n" }, { canonicalType: "file_write" }),
        ]),
        step(4, "agent", "Verified.", [
          action("t1", "Bash", { command: "bun test" }, { canonicalType: "shell_command", outputText: "ok" }),
        ]),
      ],
    });
    const pairs = sessionsToDpoPairs([session], 0);
    expect(pairs.some((pair) => pair.id.includes("recovery"))).toBe(true);
    const sft = sessionsToSftExamples([session]);
    expect(sft.length).toBeGreaterThan(0);
  });

  test("drops exact and near-duplicate SFT examples", () => {
    const session = makeSession({
      sessionId: "sess-dup",
      trajectories: [
        {
          trajectoryId: "a",
          sessionId: "sess-dup",
          harness: "claude-code",
          status: "completed",
          sourcePath: "memory",
          steps: [
            step(1, "user", "Create greeting.txt containing hello-tracekit"),
            step(2, "agent", "Writing the file.", [
              action("w1", "Write", { path: "greeting.txt", content: "hello-tracekit\n" }, { canonicalType: "file_write" }),
            ]),
            step(3, "agent", "Verified.", [
              action("t1", "Bash", { command: "bun test" }, { canonicalType: "shell_command" }),
            ]),
          ],
        },
        {
          trajectoryId: "b",
          sessionId: "sess-dup",
          harness: "claude-code",
          status: "completed",
          sourcePath: "memory",
          steps: [
            step(1, "user", "Create greeting.txt containing hello-tracekit"),
            step(2, "agent", "Writing the file.", [
              action("w1", "Write", { path: "greeting.txt", content: "hello-tracekit\n" }, { canonicalType: "file_write" }),
            ]),
            step(3, "agent", "Verified.", [
              action("t1", "Bash", { command: "bun test" }, { canonicalType: "shell_command" }),
            ]),
          ],
        },
      ],
    });
    expect(sessionsToSftExamples([session])).toHaveLength(1);
    expect(isNearDuplicate("create greeting txt file now", "create greeting txt file now please")).toBe(false);
    expect(isNearDuplicate("alpha beta gamma delta", "alpha beta gamma delta")).toBe(true);
  });
});

describe("Harbor materialization", () => {
  test("writes a Harbor task whose oracle solution passes the verifier", async () => {
    const session = await recoverSession();
    const failure = sessionsToEvalCases([session]).find((row) => row.kind === "failure");
    expect(failure).toBeDefined();
    const work = await mkdtemp(join(tmpdir(), "tracekit-harbor-"));
    const dirs = await writeHarborTasks(work, [failure!], { redact: true });
    expect(dirs).toHaveLength(1);
    const taskDir = dirs[0]!;
    for (const relative of ["instruction.md", "task.toml", "environment/Dockerfile", "tests/test.sh", "solution/solve.sh"]) {
      expect((await stat(join(taskDir, relative))).isFile()).toBe(true);
    }
    expect(await readFile(join(taskDir, "instruction.md"), "utf8")).toContain("greeting.txt");
    expect(await readFile(join(taskDir, "task.toml"), "utf8")).toContain('schema_version = "1.4"');

    const app = join(work, "app");
    const logs = join(work, "logs");
    const env = { ...process.env, APP_ROOT: app, VERIFIER_LOG_DIR: logs };
    const initialLogs = join(work, "initial-logs");
    const initial = Bun.spawn(["bash", join(taskDir, "tests/test.sh")], {
      cwd: work,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, APP_ROOT: join(work, "initial-app"), VERIFIER_LOG_DIR: initialLogs },
    });
    expect(await initial.exited).not.toBe(0);
    const solve = Bun.spawn(["bash", join(taskDir, "solution/solve.sh")], { cwd: work, stdout: "pipe", stderr: "pipe", env });
    expect(await solve.exited).toBe(0);
    const verify = Bun.spawn(["bash", join(taskDir, "tests/test.sh")], { cwd: work, stdout: "pipe", stderr: "pipe", env });
    const verifyErr = await new Response(verify.stderr).text();
    expect(await verify.exited).toBe(0);
    expect(verifyErr).toBe("");
    expect(await readFile(join(logs, "reward.txt"), "utf8")).toBe("1\n");
    expect(await readFile(join(app, "greeting.txt"), "utf8")).toBe("hello-tracekit\n");

    const emptyLogs = join(work, "empty-logs");
    const nop = Bun.spawn(["bash", join(taskDir, "tests/test.sh")], {
      cwd: work,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, APP_ROOT: join(work, "empty-app"), VERIFIER_LOG_DIR: emptyLogs },
    });
    expect(await nop.exited).not.toBe(0);
  });

  test("task layout matches Harbor required files", async () => {
    const session = await recoverSession();
    const evalCase = sessionsToEvalCases([session])[0]!;
    const task = evalCaseToHarborTask(evalCase);
    expect(task.files["instruction.md"]).toBeDefined();
    expect(task.files["task.toml"]).toContain("[verifier]");
    expect(task.files["tests/test.sh"]).toContain("reward.txt");
  });

  test("does not treat a text-only failure acknowledgment as recovery", async () => {
    const session = parseClaudeCodeSession({
      sessionPath: "sess.jsonl",
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
    });
    expect(sessionsToDpoPairs([session]).some((pair) => pair.id.includes("recovery"))).toBe(false);
  });

  test("keeps SFT examples that differ only in tool arguments", () => {
    const left = makeSession({
      sessionId: "sess-tools",
      trajectories: [
        {
          trajectoryId: "left",
          sessionId: "sess-tools",
          harness: "claude-code",
          status: "completed",
          sourcePath: "memory",
          steps: [
            step(1, "user", "Write the file"),
            step(2, "agent", "Writing the file.", [
              action("w1", "Write", { path: "a.txt", content: "one\n" }, { canonicalType: "file_write" }),
            ]),
            step(3, "agent", "Verified.", [
              action("t1", "Bash", { command: "bun test" }, { canonicalType: "shell_command" }),
            ]),
          ],
        },
        {
          trajectoryId: "right",
          sessionId: "sess-tools",
          harness: "claude-code",
          status: "completed",
          sourcePath: "memory",
          steps: [
            step(1, "user", "Write the file"),
            step(2, "agent", "Writing the file.", [
              action("w1", "Write", { path: "a.txt", content: "two\n" }, { canonicalType: "file_write" }),
            ]),
            step(3, "agent", "Verified.", [
              action("t1", "Bash", { command: "bun test" }, { canonicalType: "shell_command" }),
            ]),
          ],
        },
      ],
    });
    expect(sessionsToSftExamples([left])).toHaveLength(2);
  });

  test("rebases absolute writes against cwd and rejects parent-directory paths", () => {
    const session = makeSession({
      sessionId: "sess-path",
      cwd: "/tmp/demo-app",
      trajectories: [
        {
          trajectoryId: "traj-path",
          sessionId: "sess-path",
          harness: "claude-code",
          cwd: "/tmp/demo-app",
          status: "completed",
          sourcePath: "memory",
          steps: [
            step(1, "user", "Create greeting.txt"),
            step(2, "agent", "Writing.", [
              action(
                "w1",
                "Write",
                { path: "/tmp/demo-app/greeting.txt", content: "hello-tracekit\n" },
                { canonicalType: "file_write", path: "/tmp/demo-app/greeting.txt" },
              ),
            ]),
            step(3, "agent", "Verified.", [
              action("t1", "Bash", { command: "bun test" }, { canonicalType: "shell_command" }),
            ]),
          ],
        },
      ],
    });
    const evalCase = sessionsToEvalCases([session])[0]!;
    expect(evalCase.expected.checks.some((check) => check.path === "greeting.txt")).toBe(true);
    const unsafe = makeSession({
      sessionId: "sess-escape",
      cwd: "/tmp/demo-app",
      steps: [
        step(1, "user", "Write outside"),
        step(2, "agent", "Writing.", [
          action("w1", "Write", { path: "../escape.txt", content: "nope\n" }, { canonicalType: "file_write" }),
        ]),
        step(3, "agent", "Verified.", [
          action("t1", "Bash", { command: "bun test" }, { canonicalType: "shell_command" }),
        ]),
      ],
    });
    expect(sessionsToEvalCases([unsafe])[0]?.expected.checks.some((check) => check.path?.includes(".."))).toBe(false);
  });

  test("redacts dotenv tool output in default eval exports", () => {
    const session = makeSession({
      steps: [
        step(1, "user", "Read config"),
        step(2, "agent", "Reading.", [
          action("r1", "Read", { path: ".env" }, { path: ".env", outputText: "HOST=db.internal\nTOKEN=super-secret-value\n" }),
        ]),
      ],
    });
    const redacted = redactJsonl(sessionsToEvalJsonl([session])).text;
    expect(redacted).not.toContain("db.internal");
    expect(redacted).not.toContain("super-secret-value");
  });
});

describe("export CLI", () => {
  test("exports evals, sft, dpo, and Harbor tasks with default redaction", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-export-cli-"));
    const store = join(work, "store");
    const ingest = Bun.spawn(
      [
        "bun",
        "src/cli.ts",
        "ingest",
        "--path",
        join(FIXTURES, "pi", "2026-10-30T13-00-00-000Z_pi-recover.jsonl"),
        "--out",
        store,
      ],
      { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
    );
    expect(await ingest.exited).toBe(0);

    const evalsOut = join(work, "evals.jsonl");
    const harborOut = join(work, "harbor");
    const evals = Bun.spawn(
      ["bun", "src/cli.ts", "export", "--in", store, "--format", "evals", "--out", evalsOut, "--harbor-out", harborOut],
      { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
    );
    const evalsStdout = await new Response(evals.stdout).text();
    expect(await evals.exited).toBe(0);
    const summary = JSON.parse(evalsStdout);
    expect(summary.redacted).toBe(true);
    expect(summary.harbor_task_count).toBeGreaterThan(0);
    expect(validateEvalJsonl(await readFile(evalsOut, "utf8")).ok).toBe(true);

    const sftOut = join(work, "sft.jsonl");
    const sft = Bun.spawn(["bun", "src/cli.ts", "export", "--in", store, "--format", "sft", "--out", sftOut], {
      cwd: join(import.meta.dir, ".."),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await sft.exited).toBe(0);
    expect(validateSftJsonl(await readFile(sftOut, "utf8")).ok).toBe(true);

    const dpoOut = join(work, "dpo.jsonl");
    const dpo = Bun.spawn(
      ["bun", "src/cli.ts", "export", "--in", store, "--format", "dpo", "--min-quality", "0", "--out", dpoOut],
      { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
    );
    expect(await dpo.exited).toBe(0);
    expect(validateDpoJsonl(await readFile(dpoOut, "utf8")).ok).toBe(true);

    const onlyFailures = Bun.spawn(
      ["bun", "src/cli.ts", "export", "--in", store, "--format", "evals", "--only-failures"],
      { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
    );
    const onlyText = await new Response(onlyFailures.stdout).text();
    expect(await onlyFailures.exited).toBe(0);
    expect(onlyText).toContain("pi-recover");
  });
});

describe("export redaction", () => {
  test("redacts eval, SFT, and DPO JSONL by default inputs", async () => {
    const session = parseClaudeCodeSession({
      sessionPath: "sess.jsonl",
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
    });
    session.cwd = "/home/alice/demo-app";
    session.trajectories[0]!.steps[0]!.text += " contact alice@company.com";
    for (const body of [sessionsToEvalJsonl([session]), sessionsToSftJsonl([session]), sessionsToDpoJsonl([session])]) {
      const redacted = redactJsonl(body).text;
      expect(redacted).not.toContain("/home/alice/");
      expect(redacted).not.toContain("alice@company.com");
      if (redacted.trim()) expect(scanJsonl(redacted)).toEqual([]);
    }
  });
});
