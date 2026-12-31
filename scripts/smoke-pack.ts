import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inspectPackFiles } from "./pack-files";
import { runCommand, smokeCliCycle } from "./smoke-cli-cycle";

interface PackResult {
  filename: string;
  files: Array<{ path: string }>;
}

const repoRoot = resolve(import.meta.dir, "..");

async function main(): Promise<void> {
  const packDir = await mkdtemp(join(tmpdir(), "tracekit-pack-"));
  const packed = await runCommand(["npm", "pack", "--json", "--pack-destination", packDir], { cwd: repoRoot });
  if (packed.code !== 0) {
    throw new Error(`npm pack failed: ${packed.stderr || packed.stdout}`);
  }
  const results = JSON.parse(packed.stdout) as PackResult[];
  const pack = results[0];
  if (!pack) throw new Error("npm pack returned no tarball");

  const issues = inspectPackFiles(pack.files.map((file) => file.path));
  if (issues.length > 0) {
    throw new Error(`tarball contains unintended files:\n${issues.map((issue) => `- ${issue.path}: ${issue.message}`).join("\n")}`);
  }

  const tarball = join(packDir, pack.filename);
  const runtimes = resolveRuntimes();
  for (const runtime of runtimes) {
    await smokeInstalledTarball(tarball, runtime);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        tarball: pack.filename,
        files: pack.files.map((file) => file.path).sort(),
        runtimes: runtimes.map((runtime) => runtime.label),
      },
      null,
      2,
    ),
  );
}

function resolveRuntimes(): Array<{ label: string; node?: string; bun?: string }> {
  const node = process.env["TRACEKIT_SMOKE_NODE"] ?? "node";
  const bun = process.env["TRACEKIT_SMOKE_BUN"] ?? "bun";
  const requested = process.env["TRACEKIT_SMOKE_RUNTIME"] ?? "all";
  const runtimes = [
    { label: `node (${node})`, node },
    { label: `bun (${bun})`, bun },
  ];
  if (requested === "node") return runtimes.filter((runtime) => runtime.node);
  if (requested === "bun") return runtimes.filter((runtime) => runtime.bun);
  return runtimes;
}

async function smokeInstalledTarball(
  tarball: string,
  runtime: { label: string; node?: string; bun?: string },
): Promise<void> {
  const installDir = await mkdtemp(join(tmpdir(), "tracekit-install-"));
  await writeFile(join(installDir, "package.json"), JSON.stringify({ name: "tracekit-smoke", private: true }, null, 2));
  const install = await runCommand(["npm", "install", tarball], { cwd: installDir });
  if (install.code !== 0) {
    throw new Error(`${runtime.label} tarball install failed: ${install.stderr || install.stdout}`);
  }

  const bin = join(installDir, "node_modules", ".bin", "tracekit");
  const cli = join(installDir, "node_modules", "@tracekit", "cli", "dist", "cli.js");
  const command = runtime.bun ? [runtime.bun, cli] : [runtime.node!, cli];
  await smokeCliCycle({ label: `${runtime.label} tarball`, command, repoRoot });

  const linked = await runCommand([bin, "--help"], { cwd: installDir, env: { HOME: installDir } });
  if (linked.code !== 0 || !linked.stdout.includes("TraceKit")) {
    throw new Error(`${runtime.label} installed bin helper failed: ${linked.stderr || linked.stdout}`);
  }

  const library = await runCommand(
    runtime.bun
      ? [runtime.bun, "-e", "import { validateAtifJsonl } from '@tracekit/cli'; if (typeof validateAtifJsonl !== 'function') process.exit(1)"]
      : [
          runtime.node!,
          "--input-type=module",
          "-e",
          "import { validateAtifJsonl } from '@tracekit/cli'; if (typeof validateAtifJsonl !== 'function') process.exit(1)",
        ],
    { cwd: installDir },
  );
  if (library.code !== 0) {
    throw new Error(`${runtime.label} library import failed: ${library.stderr || library.stdout}`);
  }

  await mkdir(join(installDir, "ok"), { recursive: true });
  await readFile(join(installDir, "node_modules", "@tracekit", "cli", "package.json"), "utf8");
}

await main();
