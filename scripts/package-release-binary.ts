import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runCommand, smokeCliCycle } from "./smoke-cli-cycle";

const TARGETS = {
  "darwin-arm64": "tracekit-darwin-arm64",
  "darwin-x64": "tracekit-darwin-x64",
  "linux-arm64": "tracekit-linux-arm64",
  "linux-x64": "tracekit-linux-x64",
} as const;

type TargetName = keyof typeof TARGETS;

const repoRoot = resolve(import.meta.dir, "..");

function detectTarget(): TargetName {
  const platform = process.platform === "darwin" ? "darwin" : process.platform === "linux" ? "linux" : undefined;
  const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : undefined;
  if (!platform || !arch) {
    throw new Error(`unsupported release platform ${process.platform}/${process.arch}`);
  }
  return `${platform}-${arch}` as TargetName;
}

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

const target = (argValue("--target") as TargetName | undefined) ?? detectTarget();
if (!(target in TARGETS)) {
  throw new Error(`unknown target ${target}`);
}

const artifactBase = TARGETS[target];
const outDir = resolve(argValue("--out") ?? join(repoRoot, "artifacts"));
mkdirSync(outDir, { recursive: true });

const build = await runCommand(["bun", "run", "build:bin"], { cwd: repoRoot });
if (build.code !== 0) {
  throw new Error(`build:bin failed: ${build.stderr || build.stdout}`);
}

const binary = join(repoRoot, "dist/tracekit");
chmodSync(binary, 0o755);
await smokeCliCycle({ label: `release binary ${target}`, command: [binary], repoRoot });

const staged = join(outDir, "tracekit");
copyFileSync(binary, staged);
chmodSync(staged, 0o755);

const archive = join(outDir, `${artifactBase}.tar.gz`);
const packed = await runCommand(["tar", "-czf", archive, "-C", outDir, "tracekit"], { cwd: repoRoot });
if (packed.code !== 0) {
  throw new Error(`tar failed: ${packed.stderr || packed.stdout}`);
}

const digest = await sha256(archive);
writeFileSync(join(outDir, `${artifactBase}.tar.gz.sha256`), `${digest}  ${artifactBase}.tar.gz\n`);
console.log(JSON.stringify({ ok: true, target, archive, sha256: digest }, null, 2));

async function sha256(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(await Bun.file(path).arrayBuffer());
  return hasher.digest("hex");
}
