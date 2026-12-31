import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSessionsDetailed } from "../src/adapters/discover";
import { FIXTURES } from "./helpers";
import { writeOpencodeV2Db } from "./opencode-db";

async function runCli(
  args: string[],
  cwd: string,
  extraEnv: Record<string, string | undefined> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "src/cli", ...args], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HOME: cwd, XDG_DATA_HOME: undefined, OPENCODE_DB: undefined, ...extraEnv },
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
        "--verbose",
      ],
      work,
    );
    expect(ingest.code).toBe(0);
    const ingestJson = JSON.parse(ingest.stdout);
    expect(ingestJson.session_count).toBe(3);
    expect(ingestJson.sessions.every((session: { diagnostics?: { skippedBlank: number } }) => session.diagnostics)).toBe(true);

    const report = await runCli(["report", "--in", store, "--format", "json"], work);
    expect(report.code).toBe(0);
    const reportJson = JSON.parse(report.stdout);
    expect(reportJson.session_count).toBe(3);
    expect(Array.isArray(reportJson.clusters)).toBe(true);
    expect(report.stdout).not.toContain(["sk", "abcdefghijklmnopqrstuvwxyz"].join("-"));
    expect(report.stdout).not.toContain("/home/alice/");

    const rawReport = await runCli(["report", "--in", store, "--format", "json", "--no-redact"], work);
    expect(rawReport.code).toBe(0);
    expect(JSON.parse(rawReport.stdout).session_count).toBe(3);

    const md = await runCli(["report", "--in", store, "--format", "md"], work);
    expect(md.code).toBe(0);
    expect(md.stdout).toContain("TraceKit failure-mode report");

    const atifOut = join(work, "export.atif.jsonl");
    const exported = await runCli(["export", "--in", store, "--format", "atif", "--out", atifOut], work);
    expect(exported.code).toBe(0);
    const exportSummary = JSON.parse(exported.stdout);
    expect(exportSummary.redaction.total).toBeGreaterThan(0);
    const atif = await readFile(atifOut, "utf8");
    expect(atif).toContain("ATIF-v2.0");
    expect(atif).not.toContain(["sk", "abcdefghijklmnopqrstuvwxyz"].join("-"));
    expect(atif).not.toContain("/home/alice/");
    expect(atif).toContain("[REDACTED_API_KEY]");
    expect(atif).toContain("modified_fields");

    const cleanCheck = await runCli(["export", "--in", atifOut, "--check-redaction"], work);
    expect(cleanCheck.code).toBe(0);
    expect(JSON.parse(cleanCheck.stdout).ok).toBe(true);

    const rawOut = join(work, "raw.atif.jsonl");
    const rawExport = await runCli(
      ["export", "--in", store, "--format", "atif", "--out", rawOut, "--no-redact"],
      work,
    );
    expect(rawExport.code).toBe(0);
    const dirtyCheck = await runCli(["export", "--in", rawOut, "--check-redaction"], work);
    expect(dirtyCheck.code).not.toBe(0);
    const dirtyJson = JSON.parse(dirtyCheck.stdout);
    expect(dirtyJson.ok).toBe(false);
    expect(dirtyJson.findings.length).toBeGreaterThan(0);
    expect(JSON.stringify(dirtyJson.findings)).not.toContain(["sk", "abcdefghijklmnopqrstuvwxyz"].join("-"));
    expect(dirtyJson.findings[0].rule).toBeDefined();
    expect(dirtyJson.findings[0].line).toBeGreaterThan(0);
    expect(dirtyJson.findings[0].path).toBeDefined();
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

  test("ingests Cursor and Devin exports, then reports and validates ATIF", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cursor-devin-"));
    const store = join(work, "store");
    const ingest = await runCli(
      [
        "ingest",
        "--path",
        join(FIXTURES, "cursor", "sess-cursor-1.jsonl"),
        "--path",
        join(FIXTURES, "cursor", "composer-export.json"),
        "--path",
        join(FIXTURES, "devin", "sess-devin-1.json"),
        "--out",
        store,
      ],
      work,
    );
    expect(ingest.code).toBe(0);
    expect(JSON.parse(ingest.stdout).session_count).toBe(3);

    const cursorOnly = await runCli(
      ["ingest", "--path", join(FIXTURES, "cursor"), "--harness", "cursor", "--out", join(work, "cursor-store")],
      work,
    );
    expect(cursorOnly.code).toBe(0);
    expect(JSON.parse(cursorOnly.stdout).session_count).toBe(3);

    const devinOnly = await runCli(
      [
        "ingest",
        "--path",
        join(FIXTURES, "devin", "sess-devin-chat.jsonl"),
        "--harness",
        "devin",
        "--out",
        join(work, "devin-store"),
      ],
      work,
    );
    expect(devinOnly.code).toBe(0);
    expect(JSON.parse(devinOnly.stdout).session_count).toBe(1);

    const report = await runCli(["report", "--in", store, "--format", "json"], work);
    expect(report.code).toBe(0);
    const reportJson = JSON.parse(report.stdout);
    expect(reportJson.session_count).toBe(3);
    expect(reportJson.findings.some((finding: { detector: string }) => finding.detector === "hallucinated_path_or_tool")).toBe(
      true,
    );

    const atifOut = join(work, "cursor-devin.atif.jsonl");
    const exported = await runCli(["export", "--in", store, "--format", "atif", "--out", atifOut], work);
    expect(exported.code).toBe(0);
    const atif = await readFile(atifOut, "utf8");
    expect(atif).toContain("ATIF-v2.0");
    expect(atif).toContain('"harness":"cursor"');
    expect(atif).toContain('"harness":"devin"');

    const validate = await runCli(["validate", atifOut, "--json"], work);
    expect(validate.code).toBe(0);
    expect(JSON.parse(validate.stdout).ok).toBe(true);

    const exportsDir = join(work, "exports");
    await mkdir(exportsDir, { recursive: true });
    const copied = join(exportsDir, "chat.jsonl");
    await writeFile(copied, await readFile(join(FIXTURES, "devin", "sess-devin-chat.jsonl"), "utf8"));
    const copiedIngest = await runCli(
      ["ingest", "--path", copied, "--harness", "devin", "--out", join(work, "copied-devin")],
      work,
    );
    expect(copiedIngest.code).toBe(0);
    expect(JSON.parse(copiedIngest.stdout).session_count).toBe(1);

    const otherDir = join(work, "other");
    await mkdir(otherDir, { recursive: true });
    const otherChat = join(otherDir, "chat.jsonl");
    await writeFile(otherChat, '{"role":"user","content":"Second dump"}\n{"role":"assistant","content":"Noted."}\n');
    const mergeStore = join(work, "merge-store");
    expect((await runCli(["ingest", "--path", copied, "--harness", "devin", "--out", mergeStore], work)).code).toBe(0);
    expect((await runCli(["ingest", "--path", otherChat, "--harness", "devin", "--out", mergeStore], work)).code).toBe(0);
    const merged = await runCli(["report", "--in", mergeStore, "--format", "json"], work);
    expect(JSON.parse(merged.stdout).session_count).toBe(2);

    const transcripts = join(work, "agent-transcripts", "sess-rel");
    await mkdir(transcripts, { recursive: true });
    await writeFile(join(transcripts, "sess-rel.jsonl"), await readFile(join(FIXTURES, "cursor", "sess-cursor-1.jsonl"), "utf8"));
    const previousCwd = process.cwd();
    process.chdir(work);
    try {
      const relative = await discoverSessionsDetailed({ paths: ["agent-transcripts"], harnesses: ["cursor"] });
      expect(relative.sessions).toHaveLength(1);
    } finally {
      process.chdir(previousCwd);
    }

    const filteredRoot = await runCli(
      ["ingest", "--path", join(work, "agent-transcripts"), "--harness", "pi", "--out", join(work, "pi-store")],
      work,
    );
    expect(filteredRoot.code).not.toBe(0);
  }, 20000);

  test("ingests opencode JSON and SQLite fixtures, including --harness and zero-config discovery", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-oc-cli-"));
    const store = join(work, "store");
    const jsonSession = join(FIXTURES, "opencode", "json", "storage", "session", "proj_demo", "ses_oc_json.json");
    const ingestJson = await runCli(
      ["ingest", "--harness", "opencode", "--path", jsonSession, "--out", store],
      work,
    );
    expect(ingestJson.code).toBe(0);
    expect(JSON.parse(ingestJson.stdout).session_count).toBe(1);

    const report = await runCli(["report", "--in", store, "--format", "json", "--harness", "opencode"], work);
    expect(report.code).toBe(0);
    expect(JSON.parse(report.stdout).session_count).toBe(1);

    const atifOut = join(work, "opencode.atif.jsonl");
    const exported = await runCli(["export", "--in", store, "--format", "atif", "--out", atifOut, "--no-redact"], work);
    expect(exported.code).toBe(0);
    const atif = await readFile(atifOut, "utf8");
    expect(atif).toContain("ses_oc_json");
    expect(atif).toContain("ATIF-v2.0");
    const validate = await runCli(["validate", atifOut, "--json"], work);
    expect(validate.code).toBe(0);

    const home = join(work, "home");
    const data = join(home, ".local", "share", "opencode");
    await mkdir(data, { recursive: true });
    await writeOpencodeV2Db(join(data, "opencode.db"));
    const discovered = await runCli(["ingest", "--harness", "opencode", "--out", join(work, "home-store")], home);
    expect(discovered.code).toBe(0);
    expect(JSON.parse(discovered.stdout).session_count).toBe(1);
  }, 20000);
});
