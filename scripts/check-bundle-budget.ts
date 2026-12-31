import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

interface Baselines {
  cliJsBytes: number;
  indexJsBytes: number;
  cliJsBytesMax: number;
  indexJsBytesMax: number;
  sizeRegressionRatio: number;
  nodeHelpMs: number;
  bunHelpMs: number;
  binaryHelpMs: number;
  startupMsMax: number;
  startupRegressionRatio: number;
}

const repoRoot = resolve(import.meta.dir, "..");
const baselines = JSON.parse(readFileSync(join(repoRoot, "packaging/baselines.json"), "utf8")) as Baselines;

const sizes = {
  cliJsBytes: statSync(join(repoRoot, "dist/cli.js")).size,
  indexJsBytes: statSync(join(repoRoot, "dist/index.js")).size,
};

assertBudget("dist/cli.js", sizes.cliJsBytes, baselines.cliJsBytes, baselines.cliJsBytesMax, baselines.sizeRegressionRatio);
assertBudget(
  "dist/index.js",
  sizes.indexJsBytes,
  baselines.indexJsBytes,
  baselines.indexJsBytesMax,
  baselines.sizeRegressionRatio,
);

const nodeHelpMs = medianStartup(["node", join(repoRoot, "dist/cli.js"), "--help"]);
const bunHelpMs = medianStartup(["bun", join(repoRoot, "dist/cli.js"), "--help"]);
assertStartup("node --help", nodeHelpMs, baselines.nodeHelpMs, baselines.startupMsMax, baselines.startupRegressionRatio);
assertStartup("bun --help", bunHelpMs, baselines.bunHelpMs, baselines.startupMsMax, baselines.startupRegressionRatio);

let binaryHelpMs: number | undefined;
try {
  statSync(join(repoRoot, "dist/tracekit"));
  binaryHelpMs = medianStartup([join(repoRoot, "dist/tracekit"), "--help"]);
  assertStartup(
    "binary --help",
    binaryHelpMs,
    baselines.binaryHelpMs,
    baselines.startupMsMax,
    baselines.startupRegressionRatio,
  );
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

console.log(
  JSON.stringify(
    {
      ok: true,
      sizes,
      startupMs: { nodeHelpMs, bunHelpMs, binaryHelpMs },
      baselines,
    },
    null,
    2,
  ),
);

function assertBudget(label: string, actual: number, baseline: number, max: number, ratio: number): void {
  const allowed = Math.min(max, Math.ceil(baseline * ratio));
  if (actual > allowed) {
    throw new Error(`${label} is ${actual} bytes; budget is ${allowed} (baseline ${baseline}, max ${max})`);
  }
}

function assertStartup(label: string, actual: number, baseline: number, max: number, ratio: number): void {
  const allowed = Math.min(max, Math.ceil(baseline * ratio));
  if (actual > allowed) {
    throw new Error(`${label} took ${actual.toFixed(1)}ms; budget is ${allowed}ms (baseline ${baseline}ms, max ${max}ms)`);
  }
}

function medianStartup(command: string[]): number {
  const samples: number[] = [];
  for (let i = 0; i < 6; i++) {
    const started = performance.now();
    const proc = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
    const elapsed = performance.now() - started;
    if (proc.exitCode !== 0) {
      throw new Error(`${command.join(" ")} failed: ${proc.stderr.toString() || proc.stdout.toString()}`);
    }
    if (i > 0) samples.push(elapsed);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)] ?? samples[0]!;
}
