import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DETECTOR_IDS } from "../src/model/types";

export interface DocsIssue {
  file: string;
  message: string;
}

export interface DocsCheckResult {
  ok: boolean;
  issues: DocsIssue[];
}

const ROOT = join(import.meta.dir, "..");

const REQUIRED_FILES = [
  "README.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "PRIVACY.md",
  "docs/harbor-atif-v2-ecosystem-listing.md",
  "docs/adapters/cursor-and-devin.md",
  "docs/hooks.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
  ".github/ISSUE_TEMPLATE/bug_report.yml",
  ".github/ISSUE_TEMPLATE/detector_proposal.yml",
  ".github/ISSUE_TEMPLATE/adapter_proposal.yml",
  ".github/ISSUE_TEMPLATE/config.yml",
] as const;

const README_COMMANDS = [
  "npx @tracekit/cli --help",
  "bun src/cli.ts ingest",
  "bun src/cli.ts report --in .tracekit --format table",
  "bun src/cli.ts ui --in .tracekit --no-open",
  "bun src/cli.ts export --in .tracekit --format atif --out trajectories.atif.jsonl",
  "bun src/cli.ts validate trajectories.atif.jsonl",
] as const;

const DETECTOR_DESCRIPTION_MARKERS: Record<(typeof DETECTOR_IDS)[number], string[]> = {
  shell_retry_loop: ["retried", "80%"],
  edit_thrash: ["churn", "12 steps"],
  context_rot_post_compaction: ["compaction", "Jaccard"],
  hallucinated_path_or_tool: ["ENOENT", "unknown tool"],
  verification_skip: ["test, lint, or typecheck", "pytest"],
  token_burn_no_progress: ["20,000 tokens", "$1.00"],
  subagent_orphan: ["childTrajectoryId", "failed child"],
  human_bailout: ["please stop", "cancelled"],
};

export async function checkDocs(root = ROOT): Promise<DocsCheckResult> {
  const issues: DocsIssue[] = [];
  for (const file of REQUIRED_FILES) {
    try {
      readFileSync(join(root, file), "utf8");
    } catch {
      issues.push({ file, message: "missing required documentation file" });
    }
  }
  if (issues.length > 0) return { ok: false, issues };

  const readme = readFileSync(join(root, "README.md"), "utf8");
  const contributing = readFileSync(join(root, "CONTRIBUTING.md"), "utf8");
  const security = readFileSync(join(root, "SECURITY.md"), "utf8");
  const harbor = readFileSync(join(root, "docs/harbor-atif-v2-ecosystem-listing.md"), "utf8");
  const adapters = readFileSync(join(root, "docs/adapters/cursor-and-devin.md"), "utf8");
  const hooks = readFileSync(join(root, "docs/hooks.md"), "utf8");
  const prTemplate = readFileSync(join(root, ".github/PULL_REQUEST_TEMPLATE.md"), "utf8");

  checkReadme(readme, issues);
  checkContributing(contributing, issues);
  checkSecurity(security, issues);
  checkHarbor(harbor, issues);
  checkAdapterDocs(adapters, issues);
  checkHooks(hooks, issues);
  checkTemplates(root, prTemplate, issues);
  await checkDemoOutput(root, readme, issues);
  await checkDocumentedCommands(root, issues);

  return { ok: issues.length === 0, issues };
}

function checkReadme(readme: string, issues: DocsIssue[]): void {
  const requiredSnippets = [
    "cross-harness diagnosis and dataset curation",
    "ATIF v2.0",
    "@tracekit/cli",
    "io.tracekit.failures",
    "session viewers",
    "Demo",
    "CLI reference",
    "tracekit ui",
    "failure-cluster dashboard",
    "docs/adapters/cursor-and-devin.md",
    "--harness cursor",
    "tracekit hook",
    "docs/hooks.md",
  ];
  for (const snippet of requiredSnippets) {
    if (!readme.toLowerCase().includes(snippet.toLowerCase())) {
      issues.push({ file: "README.md", message: `missing required text: ${snippet}` });
    }
  }
  if (/\btracekit\.failures\b/.test(readme) && !readme.includes("older `tracekit.failures`")) {
    issues.push({
      file: "README.md",
      message: "failures namespace must document io.tracekit.failures as the writer namespace",
    });
  }
  if (/CI runs on Node 22[^.]*host platform/i.test(readme)) {
    issues.push({ file: "README.md", message: "stale CI/platform claim" });
  }
  for (const command of README_COMMANDS) {
    if (!readme.includes(command)) {
      issues.push({ file: "README.md", message: `missing documented command: ${command}` });
    }
  }

  const detectorRows = extractDetectorTableIds(readme);
  if (detectorRows.join(",") !== [...DETECTOR_IDS].join(",")) {
    issues.push({
      file: "README.md",
      message: `detector table ids ${detectorRows.join(", ")} do not match DETECTOR_IDS ${DETECTOR_IDS.join(", ")}`,
    });
  }
  for (const id of DETECTOR_IDS) {
    const row = readme.split("\n").find((line) => line.startsWith(`| \`${id}\` |`));
    if (!row) {
      issues.push({ file: "README.md", message: `missing detector table row for ${id}` });
      continue;
    }
    for (const marker of DETECTOR_DESCRIPTION_MARKERS[id]) {
      if (!row.includes(marker)) {
        issues.push({
          file: "README.md",
          message: `detector description for ${id} is missing marker ${JSON.stringify(marker)}`,
        });
      }
    }
  }
}

function checkContributing(contributing: string, issues: DocsIssue[]): void {
  const required = [
    "Add a pure TypeScript detector",
    "You do not need Effect",
    "src/detectors/",
    "src/model/types.ts",
    "src/detectors/index.ts",
    "bun run check:detectors",
    "Add a harness adapter",
    "Do not commit real session data",
    "anonymiz",
  ];
  for (const snippet of required) {
    if (!contributing.toLowerCase().includes(snippet.toLowerCase())) {
      issues.push({ file: "CONTRIBUTING.md", message: `missing required text: ${snippet}` });
    }
  }
}

function checkSecurity(security: string, issues: DocsIssue[]): void {
  for (const snippet of ["privately", "redaction leak", "security/advisories/new", "GitHub issue"]) {
    if (!security.toLowerCase().includes(snippet.toLowerCase())) {
      issues.push({ file: "SECURITY.md", message: `missing required text: ${snippet}` });
    }
  }
}

function checkAdapterDocs(adapters: string, issues: DocsIssue[]): void {
  for (const snippet of [
    "ingest --path",
    "--harness cursor",
    "--harness devin",
    "agent-transcripts",
    "devin --export",
    "does not open those databases",
    "cloud",
  ]) {
    if (!adapters.toLowerCase().includes(snippet.toLowerCase())) {
      issues.push({
        file: "docs/adapters/cursor-and-devin.md",
        message: `missing required text: ${snippet}`,
      });
    }
  }
}

function checkHarbor(harbor: string, issues: DocsIssue[]): void {
  for (const snippet of [
    "docs-mintlify/guides/ecosystem.mdx",
    "@tracekit/cli",
    "ATIF v2.0",
    "io.tracekit.failures",
    "publicly installable",
  ]) {
    if (!harbor.includes(snippet)) {
      issues.push({
        file: "docs/harbor-atif-v2-ecosystem-listing.md",
        message: `missing required text: ${snippet}`,
      });
    }
  }
}

function checkHooks(hooks: string, issues: DocsIssue[]): void {
  for (const snippet of [
    "tracekit hook install",
    "tracekit hook uninstall",
    "stop_hook_active",
    "fail open",
    "claude-code",
    "codex",
    "herdr",
    "pi",
    "never send session data over the network",
  ]) {
    if (!hooks.toLowerCase().includes(snippet.toLowerCase())) {
      issues.push({ file: "docs/hooks.md", message: `missing required text: ${snippet}` });
    }
  }
}

function checkTemplates(root: string, prTemplate: string, issues: DocsIssue[]): void {
  for (const snippet of ["anonymized", "No real session data", "Docs"]) {
    if (!prTemplate.includes(snippet)) {
      issues.push({
        file: ".github/PULL_REQUEST_TEMPLATE.md",
        message: `PR template must require ${JSON.stringify(snippet)}`,
      });
    }
  }
  for (const file of [
    ".github/ISSUE_TEMPLATE/bug_report.yml",
    ".github/ISSUE_TEMPLATE/detector_proposal.yml",
    ".github/ISSUE_TEMPLATE/adapter_proposal.yml",
  ]) {
    const text = readFileSync(join(root, file), "utf8");
    if (!/^name:/m.test(text) || !/^description:/m.test(text) || !/^body:/m.test(text)) {
      issues.push({ file, message: "issue form must declare name, description, and body" });
    }
    if (!/real session/i.test(text)) {
      issues.push({ file, message: "issue form must prohibit real session data" });
    }
  }
  const config = readFileSync(join(root, ".github/ISSUE_TEMPLATE/config.yml"), "utf8");
  if (!config.includes("SECURITY.md")) {
    issues.push({
      file: ".github/ISSUE_TEMPLATE/config.yml",
      message: "security contact link must point at SECURITY.md while private reporting may be unavailable",
    });
  }
  if (config.includes("security/advisories/new")) {
    issues.push({
      file: ".github/ISSUE_TEMPLATE/config.yml",
      message: "do not send reporters to private vulnerability reporting while that form is disabled",
    });
  }
}

function extractDetectorTableIds(readme: string): string[] {
  const start = readme.indexOf("## Failure-mode detectors");
  const end = readme.indexOf("### Detector benchmark");
  if (start < 0 || end < 0 || end <= start) return [];
  return [...readme.slice(start, end).matchAll(/^\| `([a-z0-9_]+)` \|/gm)].map((match) => match[1]!);
}

async function checkDemoOutput(root: string, readme: string, issues: DocsIssue[]): Promise<void> {
  const demo = extractFenceAfter(readme, "<!-- docs-demo:start -->", "<!-- docs-demo:end -->");
  if (!demo) {
    issues.push({ file: "README.md", message: "missing captured demo block marked with docs-demo comments" });
    return;
  }

  const work = mkdtempSync(join(tmpdir(), "tracekit-docs-"));
  const store = join(work, "store");
  try {
    const ingest = await runCli(root, [
      "ingest",
      "--path",
      "test/fixtures/claude-code/sess-cc-1.jsonl",
      "--path",
      "test/fixtures/codex-cli/rollout-2026-10-30T11-00-00-cx-1.jsonl",
      "--path",
      "test/fixtures/pi/2026-10-30T12-00-00-000Z_pi-sess-1.jsonl",
      "--out",
      store,
    ]);
    if (ingest.code !== 0) {
      issues.push({ file: "README.md", message: `demo ingest failed: ${ingest.stderr || ingest.stdout}` });
      return;
    }
    const ingestJson = JSON.parse(ingest.stdout) as { session_count?: number };
    if (ingestJson.session_count !== 3) {
      issues.push({ file: "README.md", message: "demo ingest did not load the three bundled fixtures" });
    }

    const table = await runCli(root, ["report", "--in", store, "--format", "table"]);
    if (table.code !== 0) {
      issues.push({ file: "README.md", message: `demo report failed: ${table.stderr || table.stdout}` });
      return;
    }
    const actual = normalizeDemo(table.stdout);
    if (!tablesMatch(demo, actual)) {
      issues.push({
        file: "README.md",
        message: "captured README demo table does not match live `report --format table` output",
      });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function checkDocumentedCommands(root: string, issues: DocsIssue[]): Promise<void> {
  const help = await runCli(root, ["--help"]);
  if (help.code !== 0) {
    issues.push({ file: "README.md", message: "tracekit --help failed" });
    return;
  }
  const helpText = stripAnsi(help.stdout + help.stderr);
  for (const command of ["ingest", "report", "export", "validate", "hook", "ui"]) {
    if (!helpText.includes(command)) {
      issues.push({ file: "README.md", message: `CLI help is missing command ${command}` });
    }
  }
  for (const id of DETECTOR_IDS) {
    if (!helpText.includes(id)) {
      issues.push({ file: "README.md", message: `CLI help is missing detector ${id}` });
    }
  }
}

function extractFenceAfter(text: string, start: string, end: string): string | undefined {
  const from = text.indexOf(start);
  const to = text.indexOf(end);
  if (from < 0 || to < 0 || to <= from) return undefined;
  const block = text.slice(from + start.length, to);
  const match = block.match(/```(?:text|bash)?\n([\s\S]*?)```/);
  return match?.[1]?.replace(/\n$/, "");
}

function normalizeDemo(text: string): string {
  return stripAnsi(text).replace(/\r\n/g, "\n").trim();
}

function tablesMatch(documented: string, actual: string): boolean {
  const documentedTable = extractTable(documented);
  const actualTable = extractTable(actual);
  return documentedTable.length > 0 && documentedTable === actualTable;
}

function extractTable(text: string): string {
  const lines = normalizeDemo(text).split("\n");
  const start = lines.findIndex((line) => line.startsWith("TraceKit failure-mode report"));
  if (start < 0) return "";
  return lines.slice(start).join("\n").trim();
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

async function runCli(
  root: string,
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "src/cli.ts", ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, NO_COLOR: "1" },
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  return { code, stdout, stderr };
}

if (import.meta.main) {
  const result = await checkDocs();
  if (!result.ok) {
    for (const issue of result.issues) {
      console.error(`${issue.file}: ${issue.message}`);
    }
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, checked: REQUIRED_FILES.length }, null, 2));
}
