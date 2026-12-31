import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SESSION_COUNT = 200;
const LARGE_COUNT = 5;
const MEMORY_BUDGET_MB = 512;

interface TimedResult {
  elapsed_ms: number;
  max_rss_mb: number;
  ok: boolean;
}

interface RuntimeResult {
  runtime: string;
  sessions: number;
  elapsed_ms: number;
  max_rss_mb: number;
  budget_mb: number;
  ok: boolean;
  cold_ingest: TimedResult;
  incremental_ingest: TimedResult;
  report: TimedResult;
}

const root = join(import.meta.dir, "..");
const work = await mkdtemp(join(tmpdir(), "tracekit-ingest-bench-"));
const sessionsDir = join(work, "sessions");
await mkdir(sessionsDir, { recursive: true });
await generateSessions(sessionsDir);

const bunResult = await runRuntime("bun", ["src/cli.ts"], join(work, "bun-store"));
const nodeCli = join(root, "dist", "cli.js");
let nodeResult: RuntimeResult | undefined;
try {
  nodeResult = await runRuntime("node", [nodeCli], join(work, "node-store"));
} catch (error) {
  nodeResult = failedRuntime("node");
  console.error(String(error));
}

let binaryResult: RuntimeResult | undefined;
const binary = join(root, "dist", "tracekit");
if (existsSync(binary)) {
  try {
    binaryResult = await runRuntime(binary, [], join(work, "bin-store"));
  } catch (error) {
    binaryResult = failedRuntime("binary");
    console.error(String(error));
  }
}

const results = {
  command: "benchmark:ingest",
  generated_sessions: SESSION_COUNT,
  large_sessions: LARGE_COUNT,
  memory_budget_mb: MEMORY_BUDGET_MB,
  bun: bunResult,
  node: nodeResult,
  binary: binaryResult,
  passed: bunResult.ok && Boolean(nodeResult?.ok) && (binaryResult ? binaryResult.ok : true),
};

const outDir = join(root, "benchmarks", "ingest");
await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results, null, 2));
if (!results.passed) process.exit(1);

async function generateSessions(dir: string): Promise<void> {
  for (let i = 0; i < SESSION_COUNT; i++) {
    const large = i < LARGE_COUNT;
    const lines = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: `bench-${i}`,
        timestamp: "2026-10-30T12:00:00.000Z",
        cwd: "/tmp/bench",
      }),
    ];
    const turns = large ? 400 : 4;
    let parent: string | null = null;
    for (let t = 0; t < turns; t++) {
      const userId = `u-${i}-${t}`;
      const agentId = `a-${i}-${t}`;
      lines.push(
        JSON.stringify({
          type: "message",
          id: userId,
          parentId: parent,
          timestamp: "2026-10-30T12:00:01.000Z",
          message: { role: "user", content: `task ${t} ${"x".repeat(large ? 200 : 20)}` },
        }),
      );
      lines.push(
        JSON.stringify({
          type: "message",
          id: agentId,
          parentId: userId,
          timestamp: "2026-10-30T12:00:02.000Z",
          message: {
            role: "assistant",
            content: [{ type: "text", text: `done ${t}` }],
            model: "claude-sonnet-4-5",
            usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, cost: { total: 0.001 } },
            stopReason: "stop",
          },
        }),
      );
      parent = agentId;
    }
    await writeFile(join(dir, `2026-10-30T12-00-00-000Z_bench-${i}.jsonl`), `${lines.join("\n")}\n`);
  }
}

async function runRuntime(runtime: string, prefix: string[], store: string): Promise<RuntimeResult> {
  const cold = await runTimed(runtime, [...prefix, "ingest", "--path", sessionsDir, "--out", store, "--concurrency", "4"]);
  const incremental = await runTimed(runtime, [
    ...prefix,
    "ingest",
    "--path",
    sessionsDir,
    "--out",
    store,
    "--concurrency",
    "4",
  ]);
  const report = await runTimed(runtime, [...prefix, "report", "--in", store, "--format", "json"]);
  const coldSummary = JSON.parse(cold.stdout) as { session_count: number };
  const incrementalSummary = JSON.parse(incremental.stdout) as { session_count: number; unchanged_count?: number };
  const reportSummary = JSON.parse(report.stdout) as { session_count: number };
  const maxRss = Math.max(cold.max_rss_mb, incremental.max_rss_mb, report.max_rss_mb);
  return {
    runtime,
    sessions: coldSummary.session_count,
    elapsed_ms: cold.elapsed_ms,
    max_rss_mb: Number(maxRss.toFixed(1)),
    budget_mb: MEMORY_BUDGET_MB,
    ok:
      coldSummary.session_count === SESSION_COUNT &&
      incrementalSummary.session_count === SESSION_COUNT &&
      reportSummary.session_count === SESSION_COUNT &&
      maxRss < MEMORY_BUDGET_MB,
    cold_ingest: { elapsed_ms: cold.elapsed_ms, max_rss_mb: cold.max_rss_mb, ok: coldSummary.session_count === SESSION_COUNT },
    incremental_ingest: {
      elapsed_ms: incremental.elapsed_ms,
      max_rss_mb: incremental.max_rss_mb,
      ok: incrementalSummary.session_count === SESSION_COUNT,
    },
    report: { elapsed_ms: report.elapsed_ms, max_rss_mb: report.max_rss_mb, ok: reportSummary.session_count === SESSION_COUNT },
  };
}

async function runTimed(
  runtime: string,
  args: string[],
): Promise<{ stdout: string; elapsed_ms: number; max_rss_mb: number }> {
  const started = Date.now();
  const proc = Bun.spawn([runtime, ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  let maxRssMb = 0;
  const sampler = setInterval(() => {
    maxRssMb = Math.max(maxRssMb, readRssMb(proc.pid));
  }, 50);
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  clearInterval(sampler);
  maxRssMb = Math.max(maxRssMb, readRssMb(proc.pid));
  const elapsed = Date.now() - started;
  if (code !== 0) {
    throw new Error(`${runtime} ${args.join(" ")} failed (${code}): ${stderr || stdout}`);
  }
  return { stdout, elapsed_ms: elapsed, max_rss_mb: Number(maxRssMb.toFixed(1)) };
}

function failedRuntime(runtime: string): RuntimeResult {
  const empty = { elapsed_ms: 0, max_rss_mb: 0, ok: false };
  return {
    runtime,
    sessions: SESSION_COUNT,
    elapsed_ms: 0,
    max_rss_mb: 0,
    budget_mb: MEMORY_BUDGET_MB,
    ok: false,
    cold_ingest: empty,
    incremental_ingest: empty,
    report: empty,
  };
}

function readRssMb(pid: number | undefined): number {
  if (!pid) return 0;
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const match = status.match(/VmRSS:\s+(\d+)\s+kB/);
    return match ? Number(match[1]) / 1024 : 0;
  } catch {
    return 0;
  }
}
