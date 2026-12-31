import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { invalidDataError, usageError } from "../cli/errors";
import { writeFileAtomic } from "../io/atomic";
import { redactText, redactValue } from "../redact/redact";
import { DEFAULT_PRICE_TABLE } from "../report/prices";
import { renderAtlasCharts } from "./charts";
import { renderAtlasCsv } from "./csv";
import { buildAtlasDataset } from "./dataset";
import { applyExclusions, loadExclusionRules, reviewExclusions } from "./exclusions";
import { buildAtlasMetrics, renderAtlasMarkdown } from "./metrics";
import { checkAtlasRedaction } from "./redaction";
import { sha256Hex, stableStringify } from "./stable";
import type { AtlasConsent, AtlasRunOptions, AtlasRunResult } from "./types";

const CONSENT_VALUES = new Set<AtlasConsent>(["personal", "permitted"]);
const GENERATED_ARTIFACTS = [
  "metrics.json",
  "report.md",
  "metrics-by-harness.csv",
  "metrics-by-failure-mode.csv",
  "metrics-by-harness-mode.csv",
  "sessions.csv",
  "charts",
  "hf-dataset",
  "redaction-check.json",
  "manifest.json",
];

export async function runAtlas(options: AtlasRunOptions): Promise<AtlasRunResult> {
  if (!CONSENT_VALUES.has(options.consent)) {
    throw usageError("atlas requires --consent personal|permitted so only personal or explicitly permitted sessions are included");
  }
  if (options.publish) {
    throw usageError(
      "publishing a Hugging Face dataset requires a separate explicit opt-in after local generation and manual redaction review; this command only writes a local dataset",
    );
  }
  if (options.sessions.length === 0) {
    throw invalidDataError("atlas corpus is empty");
  }

  await mkdir(options.outDir, { recursive: true, mode: 0o700 });
  await chmod(options.outDir, 0o700).catch(() => undefined);
  await invalidateGeneratedArtifacts(options.outDir);

  const rules = await loadExclusionRules({
    exclusions: options.exclusions,
    exclusionFile: options.exclusionFile,
  });
  const accepted = Boolean(options.acceptExclusions) && !options.reviewOnly;
  const review = reviewExclusions(options.sessions, rules, {
    consent: options.consent,
    corpusKind: options.corpusKind,
    accepted,
  });
  const reviewText = stableStringify(review);
  await writePrivate(join(options.outDir, "exclusions-review.json"), reviewText);

  if (!accepted) {
    return {
      ok: true,
      command: "atlas",
      out: options.outDir,
      review_only: true,
      corpus_sha256: "",
      included_session_count: review.included_count,
      excluded_session_count: review.excluded_count,
      files: ["exclusions-review.json"],
      redaction: { ok: true, checked_files: [] },
      published: false,
    };
  }

  const included = applyExclusions(options.sessions, review);
  if (included.length === 0) {
    throw invalidDataError("every session was excluded; refusing to write atlas metrics or a dataset");
  }

  const table = options.priceTable ?? DEFAULT_PRICE_TABLE;
  const metrics = redactValue(
    buildAtlasMetrics(included, {
      corpusKind: options.corpusKind,
      excludedCount: review.excluded_count,
      table,
    }),
  );
  const csv = renderAtlasCsv(metrics);
  const charts = renderAtlasCharts(metrics);
  const markdown = redactText(renderAtlasMarkdown(metrics)).text;
  const dataset = buildAtlasDataset(included, metrics);

  const publicFiles: Record<string, string> = {
    "metrics.json": stableStringify(metrics),
    "report.md": markdown.endsWith("\n") ? markdown : `${markdown}\n`,
    ...csv,
    ...Object.fromEntries(Object.entries(charts).map(([name, body]) => [`charts/${name}`, body])),
    ...Object.fromEntries(Object.entries(dataset).map(([name, body]) => [`hf-dataset/${name}`, body])),
  };

  const staging = await mkdtemp(join(options.outDir, ".atlas-staging-"));
  await chmod(staging, 0o700).catch(() => undefined);
  try {
    for (const [rel, body] of Object.entries(publicFiles).sort(([a], [b]) => a.localeCompare(b))) {
      await writePrivate(join(staging, rel), body);
    }

    const check = await checkAtlasRedaction(staging);
    if (!check.ok) {
      await writePrivate(
        join(options.outDir, "redaction-check.json"),
        stableStringify({
          ok: false,
          command: "atlas",
          check_redaction: true,
          finding_count: check.finding_count,
          findings: check.findings,
        }),
      );
      throw invalidDataError("atlas generation failed closed: residual sensitive data remained after redaction", {
        finding_count: check.finding_count,
        findings: check.findings,
      });
    }

    const written = ["exclusions-review.json"];
    for (const rel of Object.keys(publicFiles).sort()) {
      await writePrivate(join(options.outDir, rel), publicFiles[rel]!);
      written.push(rel);
    }
    await writePrivate(
      join(options.outDir, "redaction-check.json"),
      stableStringify({
        ok: true,
        command: "atlas",
        check_redaction: true,
        checked_files: check.checked_files,
        finding_count: 0,
        findings: [],
      }),
    );
    written.push("redaction-check.json");
    await writePrivate(
      join(options.outDir, "manifest.json"),
      stableStringify({
        schema_version: metrics.schema_version,
        corpus_sha256: metrics.corpus.sha256,
        review_sha256: sha256Hex(reviewText),
        files: written.slice().sort(),
        published: false,
        publish_opt_in_required: true,
      }),
    );
    written.push("manifest.json");

    return {
      ok: true,
      command: "atlas",
      out: options.outDir,
      review_only: false,
      corpus_sha256: metrics.corpus.sha256,
      included_session_count: included.length,
      excluded_session_count: review.excluded_count,
      files: written.sort(),
      redaction: { ok: true, checked_files: check.checked_files },
      published: false,
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export function parseConsent(value: string): AtlasConsent {
  if (value === "personal" || value === "permitted") return value;
  throw usageError("--consent must be personal or permitted");
}

async function invalidateGeneratedArtifacts(outDir: string): Promise<void> {
  for (const name of GENERATED_ARTIFACTS) {
    await rm(join(outDir, name), { recursive: true, force: true });
  }
}

async function writePrivate(path: string, body: string): Promise<void> {
  await writeFileAtomic(path, body, 0o600);
}
