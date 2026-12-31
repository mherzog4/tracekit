import { resolve } from "node:path";
import { smokeCliCycle } from "./smoke-cli-cycle";

const repoRoot = resolve(import.meta.dir, "..");
const binary = process.env["TRACEKIT_BIN"] ?? resolve(repoRoot, "dist/tracekit");

await smokeCliCycle({
  label: `binary (${binary})`,
  command: [binary],
  repoRoot,
});

console.log(JSON.stringify({ ok: true, binary }, null, 2));
