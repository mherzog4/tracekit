import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXTURES } from "./helpers";

async function runCli(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "src/cli", ...args], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HOME: cwd },
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  return { code, stdout, stderr };
}

describe("CLI", () => {
  test("ingest, report, and export work on fixtures", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-"));
    const store = join(work, "store");
    const ingest = await runCli(
      [
        "ingest",
        "--path",
        join(FIXTURES, "claude-code", "sess-cc-1.jsonl"),
        "--path",
        join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-00-00-cx-1.jsonl"),
        "--path",
        join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"),
        "--out",
        store,
      ],
      work,
    );
    expect(ingest.code).toBe(0);
    const ingestJson = JSON.parse(ingest.stdout);
    expect(ingestJson.session_count).toBe(3);

    const report = await runCli(["report", "--in", store, "--format", "json"], work);
    expect(report.code).toBe(0);
    const reportJson = JSON.parse(report.stdout);
    expect(reportJson.session_count).toBe(3);
    expect(Array.isArray(reportJson.clusters)).toBe(true);

    const md = await runCli(["report", "--in", store, "--format", "md"], work);
    expect(md.code).toBe(0);
    expect(md.stdout).toContain("TraceKit failure-mode report");

    const atifOut = join(work, "export.atif.jsonl");
    const exported = await runCli(["export", "--in", store, "--format", "atif", "--out", atifOut], work);
    expect(exported.code).toBe(0);
    const atif = await readFile(atifOut, "utf8");
    expect(atif).toContain("ATIF-v2.0");
    expect(atif).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    expect(atif).not.toContain("/home/alice/");
    expect(atif).toContain("[REDACTED_API_KEY]");
    const exportedReport = await runCli(["report", "--in", atifOut, "--format", "json"], work);
    expect(exportedReport.code).toBe(0);
    expect(JSON.parse(exportedReport.stdout).session_count).toBe(3);

    const evalsOut = join(work, "evals.jsonl");
    const evals = await runCli(
      ["export", "--in", store, "--format", "evals", "--out", evalsOut, "--no-redact"],
      work,
    );
    expect(evals.code).toBe(0);
    const evalText = await readFile(evalsOut, "utf8");
    expect(evalText).toContain("sess-cc-1");

    const validate = await runCli(["validate", atifOut, "--json"], work);
    expect(validate.code).toBe(0);
    expect(JSON.parse(validate.stdout).ok).toBe(true);

    const archiveOut = join(work, "export.atif.tar.zst");
    const archived = await runCli(["export", "--in", store, "--format", "atif", "--out", archiveOut], work);
    expect(archived.code).toBe(0);
    const archiveReport = await runCli(["report", "--in", archiveOut, "--format", "json"], work);
    expect(archiveReport.code).toBe(0);
    expect(JSON.parse(archiveReport.stdout).session_count).toBe(3);

    const eventsReport = await runCli(
      ["report", "--in", join(FIXTURES, "atif", "session.atif-e.jsonl"), "--format", "json"],
      work,
    );
    expect(eventsReport.code).toBe(0);
    expect(JSON.parse(eventsReport.stdout).session_count).toBe(1);
  }, 20000);
});
