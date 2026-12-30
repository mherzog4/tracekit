import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, statSync, mkdirSync, copyFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"

const cli = join(import.meta.dir, "../src/cli.ts")
const fixtures = join(import.meta.dir, "fixtures")

function run(args: string[]) {
  return spawnSync("bun", [cli, ...args], { encoding: "utf8" })
}

describe("CLI", () => {
  test("ingest, report, export, and validate round-trip a Claude Code fixture", () => {
    const store = mkdtempSync(join(tmpdir(), "tracekit-"))
    const session = join(fixtures, "claude-code/11111111-1111-4111-8111-111111111111.jsonl")

    const ingest = run(["ingest", "--harness", "claude-code", "--path", session, "--out", store])
    expect(ingest.status).toBe(0)
    const ingestJson = JSON.parse(ingest.stdout)
    expect(ingestJson.ingested).toHaveLength(1)

    const report = run(["report", "--store", store, "--format", "json"])
    expect(report.status).toBe(0)
    const reportJson = JSON.parse(report.stdout)
    expect(reportJson.schema).toBe("tracekit.report.v1")
    expect(reportJson.summary.findings).toBeGreaterThan(0)

    const md = run(["report", "--store", store, "--format", "md"])
    expect(md.status).toBe(0)
    expect(md.stdout).toContain("TraceKit failure-mode report")

    const exported = join(store, "out.atif.jsonl")
    const exp = run(["export", "--store", store, "--format", "atif", "--out", exported])
    expect(exp.status).toBe(0)
    const atif = readFileSync(exported, "utf8")
    expect(atif).toContain("ATIF-v2.0")
    expect(atif).toContain("io.github.mherzog4.tracekit.failures")

    const evals = run(["export", "--store", store, "--format", "evals"])
    expect(evals.status).toBe(0)
    expect(evals.stdout).toContain("trajectory_id")

    const validate = run(["validate", "--path", exported])
    expect(validate.status).toBe(0)
    expect(JSON.parse(validate.stdout).ok).toBe(true)
  })

  test("directory ingest, unique store ids, and merged multi-session export", () => {
    const store = mkdtempSync(join(tmpdir(), "tracekit-multi-"))
    const dir = mkdtempSync(join(tmpdir(), "tracekit-codex-"))
    const fixture = join(fixtures, "codex/rollout-2026-10-30T11-00-00-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl")
    mkdirSync(join(dir, "a"))
    mkdirSync(join(dir, "b"))
    copyFileSync(fixture, join(dir, "a", "session.jsonl"))
    copyFileSync(fixture, join(dir, "b", "session.jsonl"))

    const ingest = run(["ingest", "--harness", "codex", "--path", dir, "--out", store])
    expect(ingest.status).toBe(0)
    expect(JSON.parse(ingest.stdout).ingested).toHaveLength(2)

    const exported = join(store, "merged.atif.jsonl")
    const exp = run(["export", "--store", store, "--format", "atif", "--out", exported])
    expect(exp.status).toBe(0)
    const validate = run(["validate", "--path", exported])
    expect(validate.status).toBe(0)
    expect(JSON.parse(validate.stdout).ok).toBe(true)
    const mode = statSync(join(store, "sessions", JSON.parse(ingest.stdout).ingested[0].output_path.split("/").pop())).mode & 0o777
    expect(mode).toBe(0o600)
  })

  test("help exits cleanly", () => {
    const help = run(["--help"])
    expect(help.status).toBe(0)
    expect(help.stdout + help.stderr).toMatch(/ingest|TraceKit|tracekit/)
  })
})
