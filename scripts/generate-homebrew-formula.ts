import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const HOMEBREW_ARCHIVES = [
  "tracekit-darwin-arm64.tar.gz",
  "tracekit-darwin-x64.tar.gz",
  "tracekit-linux-arm64.tar.gz",
  "tracekit-linux-x64.tar.gz",
] as const;

export type HomebrewArchive = (typeof HOMEBREW_ARCHIVES)[number];

export function parseSha256Sums(text: string): Record<string, string> {
  const checksums: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!match) {
      throw new Error(`invalid SHA256SUMS line: ${rawLine}`);
    }
    checksums[match[2]!.replace(/^\.\//, "")] = match[1]!.toLowerCase();
  }
  return checksums;
}

export function renderHomebrewFormula(options: {
  version: string;
  checksums: Record<string, string>;
  repository?: string;
}): string {
  const repository = options.repository ?? "mherzog4/tracekit";
  for (const archive of HOMEBREW_ARCHIVES) {
    const digest = options.checksums[archive];
    if (!digest || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new Error(`missing SHA256 for ${archive}`);
    }
  }

  const url = (archive: HomebrewArchive) =>
    `https://github.com/${repository}/releases/download/v${options.version}/${archive}`;

  return `class Tracekit < Formula
  desc "Cross-harness coding-agent trajectory debugger and ATIF v2.0 exporter"
  homepage "https://github.com/${repository}"
  version "${options.version}"
  license "MIT"

  on_macos do
    on_arm do
      url "${url("tracekit-darwin-arm64.tar.gz")}"
      sha256 "${options.checksums["tracekit-darwin-arm64.tar.gz"]}"
    end
    on_intel do
      url "${url("tracekit-darwin-x64.tar.gz")}"
      sha256 "${options.checksums["tracekit-darwin-x64.tar.gz"]}"
    end
  end

  on_linux do
    on_arm do
      url "${url("tracekit-linux-arm64.tar.gz")}"
      sha256 "${options.checksums["tracekit-linux-arm64.tar.gz"]}"
    end
    on_intel do
      url "${url("tracekit-linux-x64.tar.gz")}"
      sha256 "${options.checksums["tracekit-linux-x64.tar.gz"]}"
    end
  end

  def install
    bin.install "tracekit"
  end

  test do
    assert_match "TraceKit", shell_output("#{bin}/tracekit --help")
  end
end
`;
}

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

if (import.meta.main) {
  const version = argValue("--version") ?? JSON.parse(readFileSync(resolve(import.meta.dir, "../package.json"), "utf8")).version;
  const checksumsPath = argValue("--checksums");
  const outPath = argValue("--out") ?? resolve(import.meta.dir, "../Formula/tracekit.rb");
  if (!checksumsPath) {
    throw new Error("usage: bun scripts/generate-homebrew-formula.ts --checksums SHA256SUMS [--version 0.1.0] [--out Formula/tracekit.rb]");
  }
  const formula = renderHomebrewFormula({
    version,
    checksums: parseSha256Sums(readFileSync(checksumsPath, "utf8")),
  });
  writeFileSync(outPath, formula);
  console.log(JSON.stringify({ ok: true, version, out: outPath }, null, 2));
}
