import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXTURES } from "./helpers";

async function runCli(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "src/cli.ts", ...args], {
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

describe("CLI errors and filters", () => {
  test("success ingest/report exits 0 with clean JSON stdout", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cli-"));
    const store = join(work, "store");
    const ingest = await runCli(
      ["ingest", "--path", join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"), "--out", store],
      work,
    );
    expect(ingest.code).toBe(0);
    expect(JSON.parse(ingest.stdout).ok).toBe(true);
    const report = await runCli(["report", "--in", store, "--format", "json"], work);
    expect(report.code).toBe(0);
    expect(JSON.parse(report.stdout).waste.totals).toBeDefined();
  });

  test("missing --path exits non-zero with an actionable message", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cli-"));
    const result = await runCli(["ingest", "--path", join(work, "missing.jsonl"), "--out", join(work, "store")], work);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("path does not exist");
  });

  test("missing store prints an actionable message", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cli-"));
    const result = await runCli(["report", "--in", join(work, "no-store"), "--json"], work);
    expect(result.code).toBe(3);
    expect(result.stdout.trim()).toBe("");
    const err = JSON.parse(result.stderr);
    expect(err.ok).toBe(false);
    expect(err.error.message).toContain("store not found");
  });

  test("empty discovery prints an actionable message", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cli-"));
    await mkdir(join(work, ".claude"), { recursive: true });
    const result = await runCli(["ingest", "--out", join(work, "store")], work);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("no sessions discovered");
  });

  test("invalid flags exit as usage errors", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cli-"));
    const result = await runCli(["report", "--format", "nope"], work);
    expect(result.code).toBe(2);
    expect(result.stderr.length).toBeGreaterThan(0);
    const json = await runCli(["report", "--format", "nope", "--json"], work);
    expect(json.code).toBe(2);
    expect(json.stdout.trim()).toBe("");
    const payload = json.stderr.slice(json.stderr.indexOf("{"));
    expect(JSON.parse(payload).error.code).toBe("usage");
  });

  test("corrupt session is skipped and remaining sessions are saved", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cli-"));
    const dir = join(work, "sessions");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "good.jsonl"), await Bun.file(join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl")).text());
    await writeFile(join(dir, "bad.jsonl"), "{this is not json\n");
    const store = join(work, "store");
    const ingest = await runCli(["ingest", "--path", dir, "--out", store], work);
    expect(ingest.code).toBe(5);
    const summary = JSON.parse(ingest.stdout);
    expect(summary.session_count).toBe(1);
    expect(summary.skipped_count).toBeGreaterThan(0);
    const strict = await runCli(["ingest", "--path", dir, "--out", join(work, "strict"), "--strict"], work);
    expect(strict.code).toBe(4);
  });

  test("filtered incremental ingest merges into an existing store", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cli-"));
    const store = join(work, "store");
    const first = await runCli(
      ["ingest", "--path", join(FIXTURES, "claude-code", "sess-cc-1.jsonl"), "--out", store],
      work,
    );
    expect(first.code).toBe(0);
    const second = await runCli(
      [
        "ingest",
        "--harness",
        "pi",
        "--path",
        join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"),
        "--out",
        store,
      ],
      work,
    );
    expect(second.code).toBe(0);
    const report = await runCli(["report", "--in", store, "--format", "json"], work);
    expect(JSON.parse(report.stdout).session_count).toBe(2);
  });

  test("parent-only Codex reingest keeps previously stored subagent trajectories", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cli-"));
    const store = join(work, "store");
    const parent = join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-10-00-cx-parent.jsonl");
    const child = join(FIXTURES, "codex-cli", "rollout-2026-10-30T11-10-00-cx-child.jsonl");
    const first = await runCli(["ingest", "--path", parent, "--path", child, "--out", store], work);
    expect(first.code).toBe(0);
    const second = await runCli(["ingest", "--path", parent, "--out", store], work);
    expect(second.code).toBe(0);
    const { readStore } = await import("../src/store/store");
    const sessions = await readStore(store);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.trajectories.length).toBeGreaterThan(1);
  });

  test("strict replace with only corrupt input leaves the previous store intact", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cli-"));
    const store = join(work, "store");
    const first = await runCli(
      ["ingest", "--path", join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"), "--out", store],
      work,
    );
    expect(first.code).toBe(0);
    const bad = join(work, "bad.jsonl");
    await writeFile(bad, "{this is not json\n");
    const strict = await runCli(["ingest", "--path", bad, "--out", store, "--strict", "--replace"], work);
    expect(strict.code).toBe(4);
    const report = await runCli(["report", "--in", store, "--format", "json"], work);
    expect(report.code).toBe(0);
    expect(JSON.parse(report.stdout).session_count).toBe(1);
  });

  test("fully malformed native sessions are skipped under strict ingest", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cli-"));
    const dir = join(work, ".claude", "projects", "demo");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "sess-cc-1.jsonl"), "{not-json\n{still-bad\n");
    const store = join(work, "store");
    const ingest = await runCli(["ingest", "--path", dir, "--out", store, "--strict"], work);
    expect(ingest.code).toBe(4);
  });

  test("concurrent ingests do not corrupt index.json", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cli-"));
    const store = join(work, "store");
    const [claude, pi] = await Promise.all([
      runCli(["ingest", "--path", join(FIXTURES, "claude-code", "sess-cc-1.jsonl"), "--out", store], work),
      runCli(["ingest", "--path", join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"), "--out", store], work),
    ]);
    expect(claude.code).toBe(0);
    expect(pi.code).toBe(0);
    const index = JSON.parse(await Bun.file(join(store, "index.json")).text());
    expect(index.sessions.length).toBe(2);
  });

  test("report table and ndjson formats work", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-cli-"));
    const store = join(work, "store");
    await runCli(["ingest", "--path", join(FIXTURES, "claude-code", "sess-cc-1.jsonl"), "--out", store], work);
    const table = await runCli(["report", "--in", store, "--format", "table"], work);
    expect(table.code).toBe(0);
    expect(table.stdout).toContain("wasted_tokens=");
    const ndjson = await runCli(["report", "--in", store, "--format", "ndjson"], work);
    expect(ndjson.code).toBe(0);
    expect(ndjson.stdout.split("\n").filter(Boolean)[0]).toContain("summary");
  });
});
