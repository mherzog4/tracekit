import { describe, expect, test } from "bun:test";
import { inspectPackFiles } from "../scripts/pack-files";
import { parseSha256Sums, renderHomebrewFormula } from "../scripts/generate-homebrew-formula";

describe("packaging", () => {
  test("npm tarball allowlist accepts intended files and rejects the native binary", () => {
    expect(
      inspectPackFiles([
        "package.json",
        "README.md",
        "PRIVACY.md",
        "LICENSE",
        "dist/cli.js",
        "dist/index.js",
        "dist/index.d.ts",
        "dist/cli.d.ts",
      ]),
    ).toEqual([]);

    const issues = inspectPackFiles([
      "package.json",
      "README.md",
      "PRIVACY.md",
      "LICENSE",
      "dist/cli.js",
      "dist/index.js",
      "dist/index.d.ts",
      "dist/tracekit",
      "src/cli.ts",
    ]);
    expect(issues.map((issue) => issue.path).sort()).toEqual(["dist/tracekit", "dist/tracekit", "src/cli.ts"]);
  });

  test("Homebrew formula renders release URLs and checksums", () => {
    const checksums = parseSha256Sums(`
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  tracekit-darwin-arm64.tar.gz
bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb  tracekit-darwin-x64.tar.gz
cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc  tracekit-linux-arm64.tar.gz
dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd  tracekit-linux-x64.tar.gz
`);
    const formula = renderHomebrewFormula({ version: "0.1.0", checksums });
    expect(formula).toContain("class Tracekit < Formula");
    expect(formula).toContain("tracekit-darwin-arm64.tar.gz");
    expect(formula).toContain("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(formula).toContain('bin.install "tracekit"');
    expect(formula).toContain('shell_output("#{bin}/tracekit --help")');
  });
});
