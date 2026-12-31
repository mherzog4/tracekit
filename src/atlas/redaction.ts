import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { scanJsonl, scanText, scanValue, type RedactionFinding } from "../redact/redact";

export interface AtlasRedactionCheck {
  ok: boolean;
  checked_files: string[];
  finding_count: number;
  findings: Array<RedactionFinding & { file: string }>;
}

const PUBLIC_SKIP = new Set(["exclusions-review.json"]);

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
