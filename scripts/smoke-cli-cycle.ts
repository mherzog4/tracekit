import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function runCommand(
  command: string[],
  options: { cwd: string; env?: Record<string, string | undefined> },
): Promise<CommandResult> {
  const proc = Bun.spawn(command, {
    cwd: options.cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...options.env },
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  return { code, stdout, stderr };
}

export function fixturePaths(repoRoot: string): string[] {
  return [
    join(repoRoot, "test/fixtures/claude-code/sess-cc-1.jsonl"),
    join(repoRoot, "test/fixtures/codex-cli/rollout-2026-10-30T11-00-00-cx-1.jsonl"),
    join(repoRoot, "test/fixtures/pi/2026-10-30T12-00-00-000Z_pi-sess-1.jsonl"),
  ];
}

export async function smokeCliCycle(options: {
  label: string;
  command: string[];
  repoRoot: string;
}): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), "tracekit-smoke-"));
  const store = join(work, "store");
  const env = { HOME: work };
  const fixtures = fixturePaths(options.repoRoot);

  const help = await runCommand([...options.command, "--help"], { cwd: work, env });
  if (help.code !== 0 || !help.stdout.includes("TraceKit")) {
    throw new Error(`${options.label} --help failed: ${help.stderr || help.stdout}`);
  }

  const ingest = await runCommand(
    [...options.command, "ingest", "--path", fixtures[0]!, "--path", fixtures[1]!, "--path", fixtures[2]!, "--out", store],
    { cwd: work, env },
  );
  if (ingest.code !== 0) {
    throw new Error(`${options.label} ingest failed: ${ingest.stderr || ingest.stdout}`);
  }
  const ingestJson = JSON.parse(ingest.stdout) as { session_count?: number };
  if (ingestJson.session_count !== 3) {
    throw new Error(`${options.label} ingest expected 3 sessions, got ${ingest.stdout}`);
  }

  const report = await runCommand([...options.command, "report", "--in", store, "--format", "json"], {
    cwd: work,
    env,
  });
  if (report.code !== 0) {
    throw new Error(`${options.label} report failed: ${report.stderr || report.stdout}`);
  }
  const reportJson = JSON.parse(report.stdout) as { session_count?: number; clusters?: unknown };
  if (reportJson.session_count !== 3 || !Array.isArray(reportJson.clusters)) {
    throw new Error(`${options.label} report produced unexpected JSON: ${report.stdout}`);
  }

  const atifOut = join(work, "export.atif.jsonl");
  const exported = await runCommand(
    [...options.command, "export", "--in", store, "--format", "atif", "--out", atifOut],
    { cwd: work, env },
  );
  if (exported.code !== 0) {
    throw new Error(`${options.label} ATIF export failed: ${exported.stderr || exported.stdout}`);
  }
  const atif = await readFile(atifOut, "utf8");
  if (!atif.includes("ATIF-v2.0")) {
    throw new Error(`${options.label} ATIF export missing schema header`);
  }

  const evalsOut = join(work, "evals.jsonl");
  const evals = await runCommand(
    [...options.command, "export", "--in", store, "--format", "evals", "--out", evalsOut],
    { cwd: work, env },
  );
  if (evals.code !== 0) {
    throw new Error(`${options.label} eval export failed: ${evals.stderr || evals.stdout}`);
  }
  const evalText = await readFile(evalsOut, "utf8");
  if (!evalText.includes("sess-cc-1")) {
    throw new Error(`${options.label} eval export missing fixture session`);
  }

  for (const format of ["sft", "dpo"] as const) {
    const out = join(work, `${format}.jsonl`);
    const exportedFormat = await runCommand(
      [...options.command, "export", "--in", store, "--format", format, "--out", out],
      { cwd: work, env },
    );
    if (exportedFormat.code !== 0) {
      throw new Error(`${options.label} ${format} export failed: ${exportedFormat.stderr || exportedFormat.stdout}`);
    }
  }

  const search = await runCommand([...options.command, "search", "sess", "--in", store], { cwd: work, env });
  if (search.code !== 0) {
    throw new Error(`${options.label} search failed: ${search.stderr || search.stdout}`);
  }
  const searchJson = JSON.parse(search.stdout) as { ok?: boolean; command?: string; hits?: unknown };
  if (searchJson.ok !== true || searchJson.command !== "search" || !Array.isArray(searchJson.hits)) {
    throw new Error(`${options.label} search produced unexpected JSON: ${search.stdout}`);
  }

  const validate = await runCommand([...options.command, "validate", atifOut, "--json"], { cwd: work, env });
  if (validate.code !== 0) {
    throw new Error(`${options.label} validate failed: ${validate.stderr || validate.stdout}`);
  }
  const validateJson = JSON.parse(validate.stdout) as { ok?: boolean };
  if (validateJson.ok !== true) {
    throw new Error(`${options.label} validate returned ${validate.stdout}`);
  }
}
