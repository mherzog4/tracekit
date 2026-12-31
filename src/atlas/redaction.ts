import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { scanJsonl, scanText, scanValue, type RedactionFinding } from "../redact/redact";
import { sha256Hex } from "./stable";

export interface AtlasRedactionCheck {
  ok: boolean;
  checked_files: string[];
  finding_count: number;
  findings: Array<RedactionFinding & { file: string }>;
}

const PUBLIC_SKIP = new Set(["exclusions-review.json"]);

export async function verifyAtlasOutput(root: string): Promise<AtlasRedactionCheck & { consistent: boolean; issues: string[] }> {
  const redaction = await checkAtlasRedaction(root);
  const issues: string[] = [];
  const reviewPath = join(root, "exclusions-review.json");
  const manifestPath = join(root, "manifest.json");
  const metricsPath = join(root, "metrics.json");
  const reviewText = await readOptional(reviewPath);
  const manifestText = await readOptional(manifestPath);
  const metricsText = await readOptional(metricsPath);

  if (reviewText) {
    const review = JSON.parse(reviewText) as { accepted?: boolean };
    if (review.accepted !== true) {
      issues.push("exclusions-review.json is not accepted; regenerate the atlas after reviewing exclusions");
    }
  }
  if (manifestText) {
    const manifest = JSON.parse(manifestText) as { corpus_sha256?: string; review_sha256?: string };
    if (!reviewText) issues.push("manifest.json is present without exclusions-review.json");
    else if (manifest.review_sha256 !== sha256Hex(reviewText)) {
      issues.push("manifest.json does not match the current exclusions review");
    }
    if (metricsText) {
      const metrics = JSON.parse(metricsText) as { corpus?: { sha256?: string } };
      if (manifest.corpus_sha256 !== metrics.corpus?.sha256) {
        issues.push("manifest.json does not match metrics.json");
      }
    } else {
      issues.push("manifest.json is present without metrics.json");
    }
  } else if (metricsText) {
    issues.push("metrics.json is present without a completed manifest.json");
  }

  return {
    ...redaction,
    ok: redaction.ok && issues.length === 0,
    consistent: issues.length === 0,
    issues,
  };
}

export async function checkAtlasRedaction(root: string): Promise<AtlasRedactionCheck> {
  const files = await listFiles(root);
  const findings: Array<RedactionFinding & { file: string }> = [];
  const checked: string[] = [];
  for (const file of files) {
    const rel = relative(root, file).replace(/\\/g, "/");
    if (PUBLIC_SKIP.has(rel) || rel.endsWith("/exclusions-review.json")) continue;
    checked.push(rel);
    const text = await readFile(file, "utf8");
    for (const finding of scanArtifact(rel, text)) {
      findings.push({ ...finding, file: rel });
    }
  }
  return {
    ok: findings.length === 0,
    checked_files: checked.sort(),
    finding_count: findings.length,
    findings,
  };
}

export function scanArtifact(path: string, text: string): RedactionFinding[] {
  if (path.endsWith(".jsonl") || path.endsWith(".atif.jsonl")) return scanJsonl(text);
  if (path.endsWith(".json")) {
    try {
      return scanValue(JSON.parse(text));
    } catch {
      return scanText(text, path, 1);
    }
  }
  const findings: RedactionFinding[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    findings.push(...scanText(lines[i] ?? "", path, i + 1));
  }
  return findings;
}

export function assertRedactedText(path: string, text: string): void {
  const findings = scanArtifact(path, text);
  if (findings.length > 0) {
    throw new Error(
      `redaction check failed for ${path}: ${findings.length} residual finding(s); first rule ${findings[0]?.rule ?? "unknown"}`,
    );
  }
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

async function listFiles(root: string): Promise<string[]> {
  const info = await stat(root);
  if (info.isFile()) return [root];
  const out: string[] = [];
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(path)));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}
