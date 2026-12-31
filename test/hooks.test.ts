import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXTURES } from "./helpers";

const CLAUDE = join(FIXTURES, "claude-code", "sess-cc-1.jsonl");
const CODEX = join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-00-00-cx-1.jsonl");
const PI = join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl");
const OPENCODE = join(FIXTURES, "opencode", "json", "storage", "session", "proj_demo", "ses_oc_json.json");
const CURSOR = join(FIXTURES, "cursor", "sess-cursor-1.jsonl");
const DEVIN = join(FIXTURES, "devin", "sess-devin-1.json");
const SECRET = ["sk", "abcdefghijklmnopqrstuvwxyz"].join("-");

async function runCli(
  args: string[],
  cwd: string,
  options: { stdin?: string; env?: Record<string, string> } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "src/cli.ts", ...args], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
    stdin: options.stdin !== undefined ? "pipe" : "ignore",
    env: { ...process.env, HOME: cwd, ...options.env },
  });
  if (options.stdin !== undefined) {
    proc.stdin.write(options.stdin);
    proc.stdin.end();
  }
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  return { code, stdout, stderr };
}

describe("post-run hooks", () => {
  test("analyzes a Claude Code Stop payload and updates only that session", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-hook-cc-"));
    const store = join(work, "store");
    await runCli(["ingest", "--path", PI, "--out", store], work);
    const payload = {
      session_id: "sess-cc-1",
      transcript_path: CLAUDE,
      cwd: work,
      hook_event_name: "Stop",
      stop_hook_active: false,
      last_assistant_message: "Done.",
    };
    const result = await runCli(["hook", "run", "--out", store, "--timeout-ms", "15000"], work, {
      stdin: JSON.stringify(payload),
    });
    expect(result.code).toBe(0);
    const summary = JSON.parse(result.stdout);
    expect(summary.ok).toBe(true);
    expect(summary.command).toBe("hook");
    expect(summary.harness).toBe("claude-code");
    expect(summary.finding_count).toBeGreaterThan(0);
    expect(summary.feedback).toBe(false);
    expect(summary.continue_requested).toBe(false);
    expect(summary.decision).toBeUndefined();
    expect(result.stdout).not.toContain(SECRET);
    expect(result.stdout).not.toContain("/home/alice/");
    const report = await runCli(["report", "--in", store, "--format", "json", "--no-redact"], work);
    expect(JSON.parse(report.stdout).session_count).toBe(2);
  });

  test("analyzes a Codex Stop payload", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-hook-cx-"));
    const store = join(work, "store");
    const payload = {
      session_id: "cx-1",
      turn_id: "turn-1",
      transcript_path: CODEX,
      cwd: work,
      hook_event_name: "Stop",
      model: "gpt-5",
      permission_mode: "default",
      stop_hook_active: false,
      last_assistant_message: "DONE",
    };
    const result = await runCli(["hook", "--out", store, "--timeout-ms", "15000"], work, {
      stdin: JSON.stringify(payload),
    });
    expect(result.code).toBe(0);
    const summary = JSON.parse(result.stdout);
    expect(summary.ok).toBe(true);
    expect(summary.harness).toBe("codex-cli");
    expect(summary.updated).toBe(true);
    expect(summary.redacted).toBe(true);
  });

  test("analyzes herdr and pi post-run inputs", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-hook-hp-"));
    const store = join(work, "store");
    const pi = await runCli(["hook", "run", "--out", store, "--timeout-ms", "15000"], work, {
      stdin: JSON.stringify({
        event: "agent_settled",
        session_id: "pi-sess-1",
        session_path: PI,
      }),
    });
    expect(pi.code).toBe(0);
    expect(JSON.parse(pi.stdout).harness).toBe("pi");
    expect(JSON.parse(pi.stdout).finding_count).toBeGreaterThan(0);

    const herdr = await runCli(["hook", "run", "--out", store, "--timeout-ms", "15000"], work, {
      env: {
        HERDR_PLUGIN_EVENT: "pane.agent_status_changed",
        HERDR_PLUGIN_EVENT_JSON: JSON.stringify({
          event: "pane.agent_status_changed",
          pane_id: "w1:p1",
          agent_status: "done",
          agent: "claude",
          agent_session_path: CLAUDE,
          session_id: "sess-cc-1",
        }),
      },
    });
    expect(herdr.code).toBe(0);
    const summary = JSON.parse(herdr.stdout);
    expect(summary.ok).toBe(true);
    expect(summary.harness).toBe("claude-code");
  });

  test("repeated invocations are idempotent and honor the loop guard", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-hook-idemp-"));
    const store = join(work, "store");
    const first = await runCli(
      ["hook", "run", "--path", CLAUDE, "--out", store, "--feedback", "--timeout-ms", "15000"],
      work,
    );
    expect(first.code).toBe(0);
    const firstSummary = JSON.parse(first.stdout);
    expect(firstSummary.updated).toBe(true);
    expect(firstSummary.continue_requested).toBe(true);
    expect(firstSummary.decision).toBe("block");
    expect(typeof firstSummary.reason).toBe("string");

    const second = await runCli(
      ["hook", "run", "--path", CLAUDE, "--out", store, "--feedback", "--timeout-ms", "15000"],
      work,
    );
    expect(second.code).toBe(0);
    const secondSummary = JSON.parse(second.stdout);
    expect(secondSummary.unchanged).toBe(true);
    expect(secondSummary.updated).toBe(false);
    expect(secondSummary.finding_count).toBe(firstSummary.finding_count);
    expect(secondSummary.continue_requested).toBe(false);
    expect(secondSummary.loop_guard.blocked).toBe(true);
    expect(secondSummary.loop_guard.reason).toBe("max_retries");
    expect(secondSummary.decision).toBeUndefined();

    const guarded = await runCli(
      ["hook", "run", "--out", store, "--feedback", "--timeout-ms", "15000"],
      work,
      {
        stdin: JSON.stringify({
          session_id: "sess-cc-1",
          transcript_path: CLAUDE,
          hook_event_name: "Stop",
          stop_hook_active: true,
        }),
      },
    );
    expect(guarded.code).toBe(0);
    const guardedSummary = JSON.parse(guarded.stdout);
    expect(guardedSummary.continue_requested).toBe(false);
    expect(guardedSummary.loop_guard.stop_hook_active).toBe(true);
    expect(guardedSummary.decision).toBeUndefined();

    const report = await runCli(["report", "--in", store, "--format", "json", "--no-redact"], work);
    expect(JSON.parse(report.stdout).session_count).toBe(1);
  });

  test("malformed input and timeouts fail open", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-hook-fail-"));
    const store = join(work, "store");
    const malformed = await runCli(["hook", "run", "--out", store], work, { stdin: "{not-json" });
    expect(malformed.code).toBe(0);
    expect(malformed.stdout.trim()).toBe("{}");
    const warning = JSON.parse(malformed.stderr);
    expect(warning.ok).toBe(false);
    expect(warning.warning.code).toBe("malformed_input");

    const missing = await runCli(["hook", "run", "--path", join(work, "missing.jsonl"), "--out", store], work);
    expect(missing.code).toBe(0);
    expect(missing.stdout.trim()).toBe("{}");
    expect(JSON.parse(missing.stderr).warning.code).toBe("missing_input");

    const timeout = await runCli(
      ["hook", "run", "--path", CLAUDE, "--out", store, "--timeout-ms", "0"],
      work,
    );
    expect(timeout.code).toBe(0);
    expect(timeout.stdout.trim()).toBe("{}");
    expect(JSON.parse(timeout.stderr).warning.code).toBe("timeout");
  });

  test("install, print, and uninstall keep unrelated hooks", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-hook-install-"));
    await mkdir(join(work, ".claude"), { recursive: true });
    await writeFile(
      join(work, ".claude", "settings.json"),
      `${JSON.stringify(
        {
          hooks: {
            Stop: [{ hooks: [{ type: "command", command: "echo keep-me" }] }],
          },
        },
        null,
        2,
      )}\n`,
    );

    const printed = await runCli(["hook", "print", "--target", "claude-code"], work);
    expect(printed.code).toBe(0);
    expect(JSON.parse(printed.stdout).templates["claude-code"].hooks.Stop).toBeDefined();

    const installed = await runCli(
      ["hook", "install", "--target", "claude-code", "--target", "codex", "--target", "pi", "--target", "herdr"],
      work,
    );
    expect(installed.code).toBe(0);
    const settings = JSON.parse(await readFile(join(work, ".claude", "settings.json"), "utf8"));
    const commands = settings.hooks.Stop.flatMap((group: { hooks: Array<{ command: string }> }) =>
      group.hooks.map((hook) => hook.command),
    );
    expect(commands).toContain("echo keep-me");
    expect(commands.some((command: string) => /(?:tracekit|cli\.(?:ts|js)).*hook run/.test(command))).toBe(true);
    expect(await readFile(join(work, ".codex", "hooks.json"), "utf8")).toMatch(/(?:tracekit|cli\.(?:ts|js)).*hook run/);
    expect(await readFile(join(work, ".pi", "agent", "extensions", "tracekit-hook.ts"), "utf8")).toContain(
      "agent_settled",
    );
    expect(await readFile(join(work, ".config", "herdr", "plugins", "tracekit", "herdr-plugin.toml"), "utf8")).toContain(
      "pane.agent_status_changed",
    );

    const uninstalled = await runCli(["hook", "uninstall", "--target", "all"], work);
    expect(uninstalled.code).toBe(0);
    const after = JSON.parse(await readFile(join(work, ".claude", "settings.json"), "utf8"));
    const remaining = after.hooks.Stop.flatMap((group: { hooks: Array<{ command: string }> }) =>
      group.hooks.map((hook) => hook.command),
    );
    expect(remaining).toEqual(["echo keep-me"]);
  });

  test("install preserves unrelated hook run handlers and refuses malformed settings", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-hook-preserve-"));
    await mkdir(join(work, ".codex"), { recursive: true });
    await writeFile(
      join(work, ".codex", "hooks.json"),
      `${JSON.stringify(
        {
          hooks: {
            Stop: [{ hooks: [{ type: "command", command: "team-review hook run" }] }],
          },
        },
        null,
        2,
      )}\n`,
    );
    const installed = await runCli(["hook", "install", "--target", "codex"], work);
    expect(installed.code).toBe(0);
    const hooks = JSON.parse(await readFile(join(work, ".codex", "hooks.json"), "utf8"));
    const commands = hooks.hooks.Stop.flatMap((group: { hooks: Array<{ command: string }> }) =>
      group.hooks.map((hook) => hook.command),
    );
    expect(commands).toContain("team-review hook run");

    await mkdir(join(work, ".claude"), { recursive: true });
    await writeFile(join(work, ".claude", "settings.json"), "{not-json");
    const broken = await runCli(["hook", "install", "--target", "claude-code"], work);
    expect(broken.code).not.toBe(0);
    expect(await readFile(join(work, ".claude", "settings.json"), "utf8")).toBe("{not-json");
  });

  test("herdr uninstall leaves unrelated plugin files in place", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-hook-herdr-"));
    const installed = await runCli(["hook", "install", "--target", "herdr"], work);
    expect(installed.code).toBe(0);
    const pluginDir = join(work, ".config", "herdr", "plugins", "tracekit");
    await writeFile(join(pluginDir, "notes.txt"), "keep me\n");
    const script = await readFile(join(pluginDir, "on-agent-done.sh"), "utf8");
    expect(script).toContain('pane get "${HERDR_PANE_ID}"');
    expect(script).not.toContain("--json");
    const uninstalled = await runCli(["hook", "uninstall", "--target", "herdr"], work);
    expect(uninstalled.code).toBe(0);
    expect(await readFile(join(pluginDir, "notes.txt"), "utf8")).toBe("keep me\n");
  });

  test("feedback retry guard survives transcript fingerprint changes", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-hook-loop-"));
    const store = join(work, "store");
    const session = join(work, "sess-cc-1.jsonl");
    await writeFile(session, await readFile(CLAUDE, "utf8"));
    const first = await runCli(
      ["hook", "run", "--path", session, "--out", store, "--feedback", "--timeout-ms", "15000"],
      work,
    );
    expect(JSON.parse(first.stdout).continue_requested).toBe(true);
    await writeFile(session, `${await readFile(session, "utf8")}\n`);
    const second = await runCli(
      ["hook", "run", "--path", session, "--out", store, "--feedback", "--timeout-ms", "15000"],
      work,
    );
    const summary = JSON.parse(second.stdout);
    expect(summary.continue_requested).toBe(false);
    expect(summary.loop_guard.reason).toBe("max_retries");
  });

  test("herdr pane get JSON resolves agent_session path", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-hook-pane-"));
    const store = join(work, "store");
    const result = await runCli(["hook", "run", "--out", store, "--timeout-ms", "15000"], work, {
      stdin: JSON.stringify({
        result: {
          pane_id: "w1:p1",
          agent: "claude",
          agent_session: { source: "herdr:claude", agent: "claude", kind: "path", value: CLAUDE },
        },
      }),
    });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).ok).toBe(true);
    expect(JSON.parse(result.stdout).harness).toBe("claude-code");
  });

  test("analyzes an opencode session through the shared harness registry", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-hook-oc-"));
    const store = join(work, "store");
    const result = await runCli(
      ["hook", "run", "--path", OPENCODE, "--harness", "opencode", "--out", store, "--timeout-ms", "15000"],
      work,
    );
    expect(result.code).toBe(0);
    const summary = JSON.parse(result.stdout);
    expect(summary.ok).toBe(true);
    expect(summary.harness).toBe("opencode");
    expect(summary.updated).toBe(true);
  });

  test("analyzes Cursor and Devin sessions through the shared harness registry", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-hook-cursor-devin-"));
    const cursor = await runCli(
      ["hook", "run", "--path", CURSOR, "--harness", "cursor", "--out", join(work, "cursor"), "--timeout-ms", "15000"],
      work,
    );
    expect(cursor.code).toBe(0);
    expect(JSON.parse(cursor.stdout).harness).toBe("cursor");

    const devin = await runCli(
      ["hook", "run", "--path", DEVIN, "--harness", "devin", "--out", join(work, "devin"), "--timeout-ms", "15000"],
      work,
    );
    expect(devin.code).toBe(0);
    expect(JSON.parse(devin.stdout).harness).toBe("devin");
  });

  test("hook modules do not open network clients", async () => {
    const files = [
      "src/hooks/run.ts",
      "src/hooks/payload.ts",
      "src/hooks/resolve.ts",
      "src/hooks/install.ts",
      "src/hooks/templates.ts",
      "src/cli/hook-commands.ts",
    ];
    for (const file of files) {
      const text = await readFile(join(import.meta.dir, "..", file), "utf8");
      expect(text).not.toMatch(/node:https?|node:net|fetch\(|XMLHttpRequest/);
    }
  });
});
