import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atlasFixturePaths, loadAtlasSessions } from "../src/atlas/load";
import { runAtlas } from "../src/atlas/pipeline";
import { checkAtlasRedaction, scanArtifact } from "../src/atlas/redaction";
import { parseExclusionList, reviewExclusions } from "../src/atlas/exclusions";
import { ATLAS_RANKING_DISCLAIMER } from "../src/atlas/methodology";

const ROOT = join(import.meta.dir, "..");

async function runCli(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "src/cli.ts", ...args], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HOME: cwd },
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  return { code, stdout, stderr };
}

describe("Harness Failure Atlas", () => {
  test("exclusion list matches directories and project names", async () => {
    const sessions = await loadAtlasSessions({ fixture: true, cwd: ROOT });
    const rules = parseExclusionList("secret-client\n# comment\n/tmp/secret-client\n");
    const review = reviewExclusions(sessions, rules, {
      consent: "personal",
      corpusKind: "fixture",
      accepted: false,
    });
    expect(review.excluded_count).toBeGreaterThan(0);
    expect(review.excluded.some((item) => item.session_id === "sess-secret-client")).toBe(true);
    expect(review.included.some((item) => item.session_id === "sess-secret-client")).toBe(false);
    expect(review.review_required).toBe(true);
  });

  test("review-only writes exclusions before any metrics", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-atlas-review-"));
    const sessions = await loadAtlasSessions({ fixture: true, cwd: ROOT });
    const fixture = await atlasFixturePaths(ROOT);
    const result = await runAtlas({
      sessions,
      outDir: work,
      consent: "personal",
      corpusKind: "fixture",
      exclusionFile: fixture.exclusions,
      reviewOnly: true,
    });
    expect(result.review_only).toBe(true);
    const names = await readdir(work);
    expect(names).toEqual(["exclusions-review.json"]);
    const review = JSON.parse(await readFile(join(work, "exclusions-review.json"), "utf8"));
    expect(review.accepted).toBe(false);
    expect(review.excluded_count).toBeGreaterThan(0);
  });

  test("fixture pipeline writes deterministic metrics, charts, and a redacted dataset", async () => {
    const first = await mkdtemp(join(tmpdir(), "tracekit-atlas-a-"));
    const second = await mkdtemp(join(tmpdir(), "tracekit-atlas-b-"));
    const sessions = await loadAtlasSessions({ fixture: true, cwd: ROOT });
    const fixture = await atlasFixturePaths(ROOT);
    const options = {
      sessions,
      consent: "personal" as const,
      corpusKind: "fixture" as const,
      exclusionFile: fixture.exclusions,
      acceptExclusions: true,
    };
    const a = await runAtlas({ ...options, outDir: first });
    const b = await runAtlas({ ...options, outDir: second });
    expect(a.review_only).toBe(false);
    expect(a.corpus_sha256).toBe(b.corpus_sha256);
    expect(a.excluded_session_count).toBeGreaterThan(0);
    expect(a.included_session_count).toBe(sessions.length - a.excluded_session_count);
    expect(a.published).toBe(false);

    const comparable = [
      "metrics.json",
      "metrics-by-harness.csv",
      "metrics-by-failure-mode.csv",
      "metrics-by-harness-mode.csv",
      "sessions.csv",
      "report.md",
      "charts/shock-wasted-tokens.svg",
      "charts/shock-wasted-cost.svg",
      "charts/failure-modes-by-harness.svg",
      "hf-dataset/README.md",
      "hf-dataset/dataset_info.json",
      "hf-dataset/data/sessions.jsonl",
      "hf-dataset/data/findings.jsonl",
      "hf-dataset/data/trajectories.atif.jsonl",
    ];
    for (const rel of comparable) {
      const left = await readFile(join(first, rel), "utf8");
      const right = await readFile(join(second, rel), "utf8");
      expect(left).toBe(right);
    }

    const metrics = JSON.parse(await readFile(join(first, "metrics.json"), "utf8"));
    expect(metrics.methodology.ranking_disclaimer).toBe(ATLAS_RANKING_DISCLAIMER);
    expect(metrics.methodology.limitations.length).toBeGreaterThan(3);
    expect(metrics.corpus.kind).toBe("fixture");
    expect(metrics.by_harness.map((bucket: { key: string }) => bucket.key).sort()).toEqual(
      ["claude-code", "codex-cli", "pi"].sort(),
    );
    expect(metrics.sessions.some((session: { session_id: string }) => session.session_id === "sess-secret-client")).toBe(
      false,
    );
    expect(JSON.stringify(metrics)).not.toContain(["sk", "abcdefghijklmnopqrstuvwxyz"].join("-"));
    expect(JSON.stringify(metrics)).not.toContain("/home/alice/");

    const report = await readFile(join(first, "report.md"), "utf8");
    expect(report).toContain("not a universal ranking");
    expect(report).toContain("Unknown-cost");

    const card = await readFile(join(first, "hf-dataset/README.md"), "utf8");
    expect(card).toContain("pretty_name: Harness Failure Atlas");
    expect(card).toContain("Publishing to Hugging Face is a separate explicit opt-in");
    expect(card).toContain("never uploads");

    const dataset = await readFile(join(first, "hf-dataset/data/trajectories.atif.jsonl"), "utf8");
    expect(dataset).toContain("ATIF-v2.0");
    expect(dataset).not.toContain(["sk", "abcdefghijklmnopqrstuvwxyz"].join("-"));
    expect(dataset).not.toContain("/home/alice/");
    expect(dataset).not.toContain("sess-secret-client");

    const check = await checkAtlasRedaction(first);
    expect(check.ok).toBe(true);
    expect(check.finding_count).toBe(0);

    const chart = await readFile(join(first, "charts/shock-wasted-tokens.svg"), "utf8");
    expect(chart.startsWith("<svg")).toBe(true);
    expect(chart).toContain("Wasted tokens by harness");
  }, 30000);

  test("generation fails closed when residual sensitive data remains", () => {
    const leaked = ["sk", "abcdefghijklmnopqrstuvwxyz"].join("-");
    const jsonFindings = scanArtifact("metrics.json", JSON.stringify({ evidence: leaked }));
    const jsonlFindings = scanArtifact("hf-dataset/data/sessions.jsonl", `${JSON.stringify({ prompt: leaked })}\n`);
    expect(jsonFindings.length).toBeGreaterThan(0);
    expect(jsonlFindings.length).toBeGreaterThan(0);
    expect(JSON.stringify(jsonFindings)).not.toContain(leaked);
    expect(JSON.stringify(jsonlFindings)).not.toContain(leaked);
  });

  test("CLI fixture run, redaction check, consent, and publish opt-in", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-atlas-cli-"));
    const reviewOut = join(work, "review");
    const review = await runCli(
      [
        "atlas",
        "--fixture",
        "--consent",
        "personal",
        "--exclude-file",
        "benchmarks/atlas/fixture/exclusions.txt",
        "--review-exclusions",
        "--out",
        reviewOut,
        "--json",
      ],
      work,
    );
    expect(review.code).toBe(0);
    expect(JSON.parse(review.stdout).review_only).toBe(true);
    expect(await readdir(reviewOut)).toEqual(["exclusions-review.json"]);

    const out = join(work, "out");
    const generated = await runCli(
      [
        "atlas",
        "--fixture",
        "--consent",
        "personal",
        "--exclude-file",
        "benchmarks/atlas/fixture/exclusions.txt",
        "--accept-exclusions",
        "--out",
        out,
        "--json",
      ],
      work,
    );
    expect(generated.code).toBe(0);
    const summary = JSON.parse(generated.stdout);
    expect(summary.ok).toBe(true);
    expect(summary.redaction.ok).toBe(true);
    expect(summary.published).toBe(false);

    const checked = await runCli(["atlas", "--in", out, "--check-redaction", "--json"], work);
    expect(checked.code).toBe(0);
    expect(JSON.parse(checked.stdout).ok).toBe(true);

    const dirtySessions = join(out, "hf-dataset/data/sessions.jsonl");
    const original = await readFile(dirtySessions, "utf8");
    await Bun.write(dirtySessions, `${original}${JSON.stringify({ prompt: ["sk", "abcdefghijklmnopqrstuvwxyz"].join("-") })}\n`);
    const dirty = await runCli(["atlas", "--in", out, "--check-redaction", "--json"], work);
    expect(dirty.code).toBe(4);
    expect(JSON.parse(dirty.stdout).ok).toBe(false);
    expect(dirty.stdout).not.toContain(["sk", "abcdefghijklmnopqrstuvwxyz"].join("-"));

    const missingConsent = await runCli(["atlas", "--fixture", "--accept-exclusions", "--out", join(work, "nope")], work);
    expect(missingConsent.code).not.toBe(0);

    const publish = await runCli(
      ["atlas", "--fixture", "--consent", "personal", "--accept-exclusions", "--publish", "--out", join(work, "pub")],
      work,
    );
    expect(publish.code).not.toBe(0);
    expect(publish.stderr + publish.stdout).toContain("separate explicit opt-in");

    const plan = Bun.spawn(["bun", "scripts/atlas-comparable-plan.ts"], {
      cwd: ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    const planOut = JSON.parse(await new Response(plan.stdout).text());
    expect(await plan.exited).toBe(0);
    expect(planOut.task_count).toBe(50);
    expect(planOut.run_count).toBe(150);
    expect(planOut.harnesses).toEqual(["claude-code", "codex-cli", "pi"]);
    expect(planOut.optional_harnesses).toContain("opencode");

    const tasks = JSON.parse(await readFile(join(ROOT, "benchmarks/atlas/corpora/tasks.json"), "utf8"));
    expect(tasks.tasks).toHaveLength(50);

    const methodology = await readFile(join(ROOT, "benchmarks/atlas/METHODOLOGY.md"), "utf8");
    expect(methodology).toContain("## Sampling");
    expect(methodology).toContain("## Exclusions");
    expect(methodology).toContain("## Overlap handling");
    expect(methodology).toContain("## Unknown-cost handling");
    expect(methodology).toContain("## Privacy screening");
    expect(methodology).toContain("## Limitations");
    expect(methodology).toContain("200 or more");
    expect(methodology).toContain("50");

    const local = await readFile(join(ROOT, "benchmarks/atlas/corpora/local-sessions.md"), "utf8");
    expect(local).toContain("200");
    const comparable = await readFile(join(ROOT, "benchmarks/atlas/corpora/comparable-tasks.md"), "utf8");
    expect(comparable).toContain("opencode");

    const metricsStat = await stat(join(out, "metrics.json"));
    expect(metricsStat.mode & 0o777).toBe(0o600);
  }, 30000);
});
