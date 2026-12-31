import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";

export interface PurityIssue {
  file: string;
  message: string;
}

export interface PurityResult {
  ok: boolean;
  files: string[];
  issues: PurityIssue[];
}

const EFFECT_SPEC = /^(?:effect(?:\/.*)?|@effect\/.*)$/;
const FS_SPEC = /^(?:node:)?fs(?:\/promises)?$/;
const CLOCK_OR_RANDOM =
  /\b(?:Date\.now\s*\(|new\s+Date\s*\(|Math\.random\s*\(|performance\.now\s*\(|process\.hrtime\b|crypto\.random(?:UUID|Bytes|Fill)?\b|crypto\.getRandomValues\s*\()/;

const IMPORT_FROM = /(?:import|export)\s+(type\s+)?(?:[^'"\n]+from\s+)?["']([^"']+)["']/g;
const SIDE_EFFECT_IMPORT = /(?:^|\n)\s*import\s+["']([^"']+)["']/g;
const DYNAMIC_IMPORT = /import\s*\(\s*["']([^"']+)["']\s*\)/g;
const REQUIRE_CALL = /require\s*\(\s*["']([^"']+)["']\s*\)/g;

export function checkDetectorPurity(detectorsDir: string, projectRoot = resolve(detectorsDir, "../..")): PurityResult {
  const issues: PurityIssue[] = [];
  const visited = new Set<string>();
  const queue = listTsFiles(detectorsDir);

  while (queue.length > 0) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const source = readFileSync(file, "utf8");
    const rel = relative(projectRoot, file) || file;
    scanSource(rel, source, issues);
    for (const spec of collectImports(source)) {
      if (EFFECT_SPEC.test(spec.specifier)) {
        issues.push({
          file: rel,
          message: `${spec.typeOnly ? "type " : ""}import from forbidden module ${spec.specifier}`,
        });
        continue;
      }
      if (FS_SPEC.test(spec.specifier)) {
        issues.push({ file: rel, message: `filesystem import ${spec.specifier}` });
        continue;
      }
      if (!spec.specifier.startsWith(".")) continue;
      const resolved = resolveImport(file, spec.specifier);
      if (resolved) queue.push(resolved);
    }
  }

  return { ok: issues.length === 0, files: [...visited].map((file) => relative(projectRoot, file)).sort(), issues };
}

function scanSource(file: string, source: string, issues: PurityIssue[]): void {
  const stripped = stripCommentsAndStrings(source);
  if (CLOCK_OR_RANDOM.test(stripped)) {
    issues.push({ file, message: "clock or random usage is forbidden in detector import graph" });
  }
}

function collectImports(source: string): Array<{ specifier: string; typeOnly: boolean }> {
  const found: Array<{ specifier: string; typeOnly: boolean }> = [];
  for (const match of source.matchAll(IMPORT_FROM)) {
    found.push({ specifier: match[2]!, typeOnly: Boolean(match[1]) });
  }
  for (const match of source.matchAll(SIDE_EFFECT_IMPORT)) {
    found.push({ specifier: match[1]!, typeOnly: false });
  }
  for (const match of source.matchAll(DYNAMIC_IMPORT)) {
    found.push({ specifier: match[1]!, typeOnly: false });
  }
  for (const match of source.matchAll(REQUIRE_CALL)) {
    found.push({ specifier: match[1]!, typeOnly: false });
  }
  return found;
}

function resolveImport(fromFile: string, specifier: string): string | undefined {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base, `${base}.ts`, `${base}.js`, join(base, "index.ts")];
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) out.push(...listTsFiles(path));
    else if (extname(name) === ".ts") out.push(path);
  }
  return out;
}

function stripCommentsAndStrings(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/.*$/gm, " ")
    .replace(/(['"`])(?:\\.|(?!\1)[\s\S])*?\1/g, '""');
}

function main(): void {
  const root = resolve(import.meta.dir, "..");
  const result = checkDetectorPurity(join(root, "src/detectors"), root);
  if (!result.ok) {
    for (const issue of result.issues) {
      console.error(`${issue.file}: ${issue.message}`);
    }
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, files: result.files }, null, 2));
}

if (import.meta.main) main();
