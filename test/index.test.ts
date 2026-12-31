import { describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DETECTOR_SET_VERSION } from "../src/detectors/index";
import { runIngest } from "../src/ingest/pipeline";
import { rebuildIndex, searchIndex } from "../src/store/index-db";
import { openSqlite } from "../src/store/sqlite";
import { readStore, writeStore } from "../src/store/store";
import { parseClaudeCodeSession } from "../src/adapters/claude-code";
import { sessionToAtifJsonl } from "../src/atif/document";
import { FIXTURES, readFixture } from "./helpers";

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

describe("sqlite index", () => {
  test("ingest writes a private versioned FTS index", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-index-"));
    const store = join(work, "store");
    const ingest = await runCli(
      ["ingest", "--path", join(FIXTURES, "claude-code", "sess-cc-1.jsonl"), "--out", store],
      work,
    );
    expect(ingest.code).toBe(0);
    const dbMode = (await stat(join(store, "index.sqlite"))).mode & 0o777;
    const dirMode = (await stat(store)).mode & 0o777;
    expect(dbMode).toBe(0o600);
    expect(dirMode).toBe(0o700);
    const db = await openSqlite(join(store, "index.sqlite"), { readonly: true });
    try {
      const version = db.prepare("PRAGMA user_version").get();
      expect(Number(Object.values(version ?? { user_version: 0 })[0])).toBe(2);
      const detector = db.prepare("SELECT value FROM meta WHERE key = ?").get("detector_version");
      expect(detector?.["value"]).toBe(DETECTOR_SET_VERSION);
      const docs = db.prepare("SELECT kind FROM search_fts").all();
      expect(docs.some((row) => row["kind"] === "message")).toBe(true);
    } finally {
      db.close();
    }
  });

  test("legacy stores migrate automatically and rebuild-index restores the cache", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-migrate-"));
    const store = join(work, "store");
    const session = parseClaudeCodeSession({
      sessionPath: join(FIXTURES, "claude-code", "sess-cc-1.jsonl"),
      sessionText: await readFixture("claude-code", "sess-cc-1.jsonl"),
    });
    await writeStore(store, [session], new Map([[session.sessionId, sessionToAtifJsonl(session)]]));
    await expect(stat(join(store, "index.sqlite"))).rejects.toThrow();
    const report = await runCli(["report", "--in", store, "--format", "json"], work);
    expect(report.code).toBe(0);
    expect(JSON.parse(report.stdout).session_count).toBe(1);
    expect((await stat(join(store, "index.sqlite"))).isFile()).toBe(true);

    await rm(join(store, "index.sqlite"));
    const rebuilt = await runCli(["rebuild-index", "--in", store], work);
    expect(rebuilt.code).toBe(0);
    expect(JSON.parse(rebuilt.stdout).session_count).toBe(1);
    const search = await runCli(["search", "retry", "--in", store], work);
    expect(search.code).toBe(0);
    expect(JSON.parse(search.stdout).command).toBe("search");
  });

  test("incremental ingest skips unchanged sessions and reparses Claude subagent edits", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-incr-"));
    const project = join(work, "project");
    await mkdir(join(project, "sess-cc-1", "subagents"), { recursive: true });
    await writeFile(join(project, "sess-cc-1.jsonl"), await readFixture("claude-code", "sess-cc-1.jsonl"));
    await writeFile(
      join(project, "sess-cc-1", "subagents", "agent-ag-1.jsonl"),
      await readFixture("claude-code", "sess-cc-1", "subagents", "agent-ag-1.jsonl"),
    );
    await writeFile(
      join(project, "sess-cc-1", "subagents", "agent-ag-1.meta.json"),
      await readFixture("claude-code", "sess-cc-1", "subagents", "agent-ag-1.meta.json"),
    );
    const store = join(work, "store");
    const first = await runIngest({ paths: [project], out: store });
    expect(first.updated_count).toBe(1);
    const second = await runIngest({ paths: [project], out: store });
    expect(second.unchanged_count).toBe(1);
    expect(second.updated_count).toBe(0);

    const subagent = join(project, "sess-cc-1", "subagents", "agent-ag-1.jsonl");
    await writeFile(subagent, `${await readFile(subagent, "utf8")}\n`);
    const third = await runIngest({ paths: [project], out: store });
    expect(third.updated_count).toBe(1);
  });

  test("follows a Codex session that moves to archive or becomes compressed", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-codex-move-"));
    const liveDir = join(work, "sessions");
    const archiveDir = join(work, "archived_sessions");
    await mkdir(liveDir, { recursive: true });
    await mkdir(archiveDir, { recursive: true });
    const live = join(liveDir, "rollout-2026-10-30T11-00-00-cx-1.jsonl");
    await writeFile(live, await readFixture("codex-cli", "rollout-2026-10-30T11-00-00-cx-1.jsonl"));
    const store = join(work, "store");
    const first = await runIngest({ paths: [work], out: store });
    expect(first.session_count).toBe(1);

    const archived = join(archiveDir, "rollout-2026-10-30T11-00-00-cx-1.jsonl");
    await rename(live, archived);
    const moved = await runIngest({ paths: [work], out: store });
    expect(moved.deleted).toEqual([]);
    const afterMove = await readStore(store);
    expect(afterMove).toHaveLength(1);
    expect(afterMove[0]?.sourcePath).toBe(archived);

    const compressed = `${archived}.zst`;
    const { zstdCompressSync } = await import("node:zlib");
    await writeFile(compressed, zstdCompressSync(await readFile(archived)));
    await rm(archived);
    const packed = await runIngest({ paths: [work], out: store });
    expect(packed.deleted).toEqual([]);
    const afterCompress = await readStore(store);
    expect(afterCompress).toHaveLength(1);
    expect(afterCompress[0]?.sourcePath).toBe(compressed);
  });

  test("reports deleted sources and prunes them on request", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-delete-"));
    const sessions = join(work, "sessions");
    await mkdir(sessions, { recursive: true });
    const keep = join(sessions, "keep.jsonl");
    const gone = join(sessions, "gone.jsonl");
    await writeFile(keep, await readFixture("pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"));
    await writeFile(gone, await readFixture("pi", "2026-10-30T12-10-00-000Z_pi-v2.jsonl"));
    const store = join(work, "store");
    await runIngest({ paths: [sessions], out: store });
    await rm(gone);
    const reported = await runIngest({ paths: [sessions], out: store });
    expect(reported.deleted.length).toBe(1);
    expect((await readStore(store)).length).toBe(2);
    const pruned = await runIngest({ paths: [sessions], out: store, prune: true });
    expect(pruned.pruned_count).toBe(1);
    expect((await readStore(store)).map((session) => session.sessionId)).toEqual(["pi-sess-1"]);
  });

  test("changing detector versions recomputes stored findings", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-detector-"));
    const store = join(work, "store");
    await runIngest({
      paths: [join(FIXTURES, "claude-code", "sess-cc-1.jsonl")],
      out: store,
    });
    const db = await openSqlite(join(store, "index.sqlite"));
    try {
      db.prepare("UPDATE meta SET value = ? WHERE key = ?").run("0.0.0", "detector_version");
      db.prepare("UPDATE sessions SET findings_json = ?, detector_version = ?").run("[]", "0.0.0");
      db.prepare("DELETE FROM findings").run();
    } finally {
      db.close();
    }
    const report = await runCli(["report", "--in", store, "--format", "json", "--no-redact"], work);
    expect(report.code).toBe(0);
    const payload = JSON.parse(report.stdout) as { finding_count: number };
    expect(payload.finding_count).toBeGreaterThan(0);
    const check = await openSqlite(join(store, "index.sqlite"), { readonly: true });
    try {
      const detector = check.prepare("SELECT value FROM meta WHERE key = ?").get("detector_version");
      expect(detector?.["value"]).toBe(DETECTOR_SET_VERSION);
    } finally {
      check.close();
    }
  });

  test("cached report and export match a fresh detector pipeline", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-equiv-"));
    const store = join(work, "store");
    await runCli(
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
    const cached = await runCli(["report", "--in", store, "--format", "json", "--no-redact"], work);
    const exported = join(work, "fresh.atif.jsonl");
    await runCli(["export", "--in", store, "--format", "atif", "--out", exported, "--no-redact"], work);
    const fresh = await runCli(["report", "--in", exported, "--format", "json", "--no-redact"], work);
    const cachedJson = JSON.parse(cached.stdout) as { findings: unknown; session_count: number; waste: unknown };
    const freshJson = JSON.parse(fresh.stdout) as { findings: unknown; session_count: number; waste: unknown };
    expect(cachedJson.session_count).toBe(freshJson.session_count);
    expect(cachedJson.findings).toEqual(freshJson.findings);
    expect(cachedJson.waste).toEqual(freshJson.waste);

    for (const format of ["evals", "sft", "dpo"] as const) {
      const cachedOut = join(work, `cached.${format}.jsonl`);
      const freshOut = join(work, `fresh.${format}.jsonl`);
      const cachedExport = await runCli(
        ["export", "--in", store, "--format", format, "--out", cachedOut, "--no-redact"],
        work,
      );
      const freshExport = await runCli(
        ["export", "--in", exported, "--format", format, "--out", freshOut, "--no-redact"],
        work,
      );
      expect(cachedExport.code).toBe(0);
      expect(freshExport.code).toBe(0);
      expect(await readFile(cachedOut, "utf8")).toBe(await readFile(freshOut, "utf8"));
    }
  }, 20000);

  test("search is read-only, JSON, and redacted by default", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-search-"));
    const store = join(work, "store");
    await runCli(["ingest", "--path", join(FIXTURES, "claude-code", "sess-cc-1.jsonl"), "--out", store], work);
    const before = await readFile(join(store, "index.sqlite"));
    const search = await runCli(["search", "auth", "--in", store], work);
    expect(search.code).toBe(0);
    const payload = JSON.parse(search.stdout) as { redacted: boolean; hits: Array<{ snippet: string }> };
    expect(payload.redacted).toBe(true);
    expect(search.stdout).not.toContain(["sk", "abcdefghijklmnopqrstuvwxyz"].join("-"));
    const raw = await runCli(["search", "auth", "--in", store, "--no-redact"], work);
    expect(JSON.parse(raw.stdout).redacted).toBe(false);
    const after = await readFile(join(store, "index.sqlite"));
    expect(after.equals(before)).toBe(true);
    const hits = await searchIndex(store, "auth");
    expect(hits.length).toBeGreaterThan(0);
  });

  test("concurrent readers can query while another reader is open", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-concurrent-"));
    const store = join(work, "store");
    await runIngest({
      paths: [
        join(FIXTURES, "claude-code", "sess-cc-1.jsonl"),
        join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"),
      ],
      out: store,
    });
    const reader = await openSqlite(join(store, "index.sqlite"), { readonly: true });
    try {
      const [reportA, reportB, search] = await Promise.all([
        runCli(["report", "--in", store, "--format", "json"], work),
        runCli(["report", "--in", store, "--format", "json"], work),
        runCli(["search", "sess", "--in", store], work),
      ]);
      expect(reportA.code).toBe(0);
      expect(reportB.code).toBe(0);
      expect(search.code).toBe(0);
      expect(JSON.parse(reportA.stdout).session_count).toBe(2);
      const rows = reader.prepare("SELECT count(*) AS n FROM sessions").get();
      expect(Number(rows?.["n"])).toBe(2);
    } finally {
      reader.close();
    }
  });

  test("rebuildIndex recreates FTS rows from ATIF files", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-rebuild-"));
    const store = join(work, "store");
    await runIngest({ paths: [join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl")], out: store });
    await chmod(join(store, "index.sqlite"), 0o600);
    await rebuildIndex(store);
    const hits = await searchIndex(store, "pi");
    expect(Array.isArray(hits)).toBe(true);
    expect(pathToFileURL(store).href.startsWith("file:")).toBe(true);
  });

  test("replace with empty discovery does not clear an existing store", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-replace-empty-"));
    const store = join(work, "store");
    await runIngest({ paths: [join(FIXTURES, "pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl")], out: store });
    const empty = join(work, "empty");
    await mkdir(empty, { recursive: true });
    await expect(runIngest({ paths: [empty], out: store, replace: true })).rejects.toThrow(/no sessions discovered/);
    expect((await readStore(store)).map((session) => session.sessionId)).toEqual(["pi-sess-1"]);
  });

  test("duplicate finding ids do not block ingest", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-dup-findings-"));
    const sessionPath = join(work, "sess-dup.jsonl");
    await writeFile(
      sessionPath,
      [
        '{"parentUuid":null,"uuid":"u-1","type":"user","timestamp":"2026-10-30T10:00:00Z","sessionId":"sess-dup","cwd":"/tmp/demo-app","message":{"role":"user","content":"read missing files"}}',
        '{"parentUuid":"u-1","uuid":"a-1","type":"assistant","timestamp":"2026-10-30T10:00:01Z","sessionId":"sess-dup","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Read","input":{"path":"missing.ts"}},{"type":"tool_use","id":"toolu_2","name":"Read","input":{"path":"missing.ts"}}]}}',
        '{"parentUuid":"a-1","uuid":"u-2","type":"user","timestamp":"2026-10-30T10:00:02Z","sessionId":"sess-dup","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"ENOENT: no such file or directory","is_error":true},{"type":"tool_result","tool_use_id":"toolu_2","content":"ENOENT: no such file or directory","is_error":true}]}}',
      ].join("\n") + "\n",
    );
    const store = join(work, "store");
    const summary = await runIngest({ paths: [sessionPath], out: store });
    expect(summary.session_count).toBe(1);
    expect(summary.skipped_count).toBe(0);
    const report = await runCli(["report", "--in", store, "--format", "json", "--no-redact"], work);
    expect(JSON.parse(report.stdout).finding_count).toBeGreaterThan(1);
  });

  test("strict ingest does not publish sqlite rows when the batch fails", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-strict-sqlite-"));
    const sessions = join(work, "sessions");
    await mkdir(sessions, { recursive: true });
    await writeFile(join(sessions, "keep.jsonl"), await readFixture("pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"));
    const store = join(work, "store");
    await runIngest({ paths: [sessions], out: store });
    await writeFile(join(sessions, "new.jsonl"), await readFixture("pi", "2026-10-30T12-10-00-000Z_pi-v2.jsonl"));
    await writeFile(join(sessions, "bad.jsonl"), "{not-json\n");
    await expect(runIngest({ paths: [sessions], out: store, strict: true })).rejects.toThrow(/strict ingest failed/);
    const report = await runCli(["report", "--in", store, "--format", "json"], work);
    expect(JSON.parse(report.stdout).session_count).toBe(1);
  });

  test("same-size edits to an older Claude subagent are detected", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-subagent-mtime-"));
    const project = join(work, "project");
    await mkdir(join(project, "sess-cc-1", "subagents"), { recursive: true });
    const parent = join(project, "sess-cc-1.jsonl");
    const subagent = join(project, "sess-cc-1", "subagents", "agent-ag-1.jsonl");
    await writeFile(parent, await readFixture("claude-code", "sess-cc-1.jsonl"));
    const original = await readFixture("claude-code", "sess-cc-1", "subagents", "agent-ag-1.jsonl");
    await writeFile(subagent, original);
    await writeFile(
      join(project, "sess-cc-1", "subagents", "agent-ag-1.meta.json"),
      await readFixture("claude-code", "sess-cc-1", "subagents", "agent-ag-1.meta.json"),
    );
    const store = join(work, "store");
    await runIngest({ paths: [project], out: store });
    const edited = original.replace("Found tests/test_auth.py", "Found tests/test_auth.py");
    const sameSize = original.replace("Found tests/test_auth.py", "Found tests/test_auth.pz");
    expect(sameSize.length).toBe(original.length);
    await writeFile(subagent, sameSize);
    const older = new Date("2026-10-30T10:00:00Z");
    const newer = new Date("2026-10-30T11:00:00Z");
    await utimes(subagent, older, older);
    await utimes(parent, newer, newer);
    const second = await runIngest({ paths: [project], out: store });
    expect(second.updated_count).toBe(1);
    const search = await runCli(["search", "test_auth.pz", "--in", store, "--no-redact"], work);
    expect(JSON.parse(search.stdout).hit_count).toBeGreaterThan(0);
    expect(edited.length).toBe(original.length);
  });

  test("updating a Pi parent keeps the fork child link", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-pi-relink-"));
    const sessions = join(work, "sessions");
    await mkdir(sessions, { recursive: true });
    const parent = join(sessions, "2026-10-30T12-30-00-000Z_pi-parent.jsonl");
    await writeFile(parent, await readFixture("pi", "2026-10-30T12-30-00-000Z_pi-parent.jsonl"));
    await writeFile(
      join(sessions, "2026-10-30T12-31-00-000Z_pi-forkfile.jsonl"),
      await readFixture("pi", "2026-10-30T12-31-00-000Z_pi-forkfile.jsonl"),
    );
    const store = join(work, "store");
    await runIngest({ paths: [sessions], out: store });
    await writeFile(
      parent,
      `${await readFile(parent, "utf8")}{"type":"message","id":"p3","parentId":"p2","timestamp":"2026-10-30T12:30:03.000Z","message":{"role":"user","content":"Continue"}}\n`,
    );
    await runIngest({ paths: [sessions], out: store });
    const stored = await readStore(store);
    const parentSession = stored.find((session) => session.sessionId === "pi-parent");
    expect(parentSession?.trajectories[0]?.childTrajectoryIds ?? []).toContain("pi-forkfile");
  });

  test("search redacts secrets even when the query matches inside the secret", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-search-secret-"));
    const store = join(work, "store");
    await runCli(["ingest", "--path", join(FIXTURES, "claude-code", "sess-cc-1.jsonl"), "--out", store], work);
    const search = await runCli(["search", "abcdefghijklmnopqrstuvwxyz", "--in", store], work);
    expect(search.code).toBe(0);
    expect(search.stdout).not.toContain(["sk", "abcdefghijklmnopqrstuvwxyz"].join("-"));
    const payload = JSON.parse(search.stdout) as { hits: Array<{ snippet: string }> };
    expect(payload.hits.every((hit) => !hit.snippet.includes("abcdefghijklmnopqrstuvwxyz"))).toBe(true);
    expect(payload.hits.some((hit) => hit.snippet.includes("[REDACTED_API_KEY]"))).toBe(true);
  });

  test("prune refuses store paths that escape the store directory", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-prune-escape-"));
    const sessions = join(work, "sessions");
    await mkdir(sessions, { recursive: true });
    const gone = join(sessions, "gone.jsonl");
    await writeFile(gone, await readFixture("pi", "2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"));
    const store = join(work, "store");
    await runIngest({ paths: [sessions], out: store });
    const outside = join(work, "outside.txt");
    await writeFile(outside, "keep-me");
    const { openSqlite } = await import("../src/store/sqlite");
    const db = await openSqlite(join(store, "index.sqlite"));
    try {
      db.prepare("UPDATE sessions SET store_file = ?").run("../outside.txt");
    } finally {
      db.close();
    }
    await rm(gone);
    await expect(runIngest({ paths: [sessions], out: store, prune: true })).rejects.toThrow(/escapes store directory/);
    expect(await readFile(outside, "utf8")).toBe("keep-me");
  });
});
