export const PACK_REQUIRED_FILES = [
  "package.json",
  "README.md",
  "PRIVACY.md",
  "LICENSE",
  "dist/cli.js",
  "dist/index.js",
  "dist/index.d.ts",
] as const;

const ALLOWED_PACK_FILE =
  /^(?:package\.json|README\.md|PRIVACY\.md|LICENSE|dist\/.+\.js|dist\/.+\.d\.ts)$/;

export interface PackFileIssue {
  path: string;
  message: string;
}

export function inspectPackFiles(paths: string[]): PackFileIssue[] {
  const issues: PackFileIssue[] = [];
  const normalized = paths.map((path) => path.replace(/^\.\//, "").replace(/^package\//, ""));
  const present = new Set(normalized);

  for (const required of PACK_REQUIRED_FILES) {
    if (!present.has(required)) {
      issues.push({ path: required, message: "missing from npm tarball" });
    }
  }

  for (const path of normalized) {
    if (!ALLOWED_PACK_FILE.test(path)) {
      issues.push({ path, message: "unexpected file in npm tarball" });
    }
    if (path === "dist/tracekit" || path.endsWith("/tracekit") || path.includes("tracekit-")) {
      issues.push({ path, message: "native binary must not ship in the npm tarball" });
    }
  }

  return issues;
}
