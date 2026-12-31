#!/usr/bin/env bun
import { atlasFixturePaths, loadAtlasSessions } from "../src/atlas/load";
import { parseConsent, runAtlas } from "../src/atlas/pipeline";
import { checkAtlasRedaction } from "../src/atlas/redaction";
import type { AtlasCorpusKind } from "../src/atlas/types";
import { DEFAULT_PRICE_TABLE, parsePriceTable } from "../src/report/prices";
import { readFile } from "node:fs/promises";

interface Args {
  input?: string;
  paths: string[];
  out: string;
  fixture: boolean;
  corpus?: AtlasCorpusKind;
  consent?: string;
  exclude: string[];
  excludeFile?: string;
  acceptExclusions: boolean;
  reviewExclusions: boolean;
  checkRedaction: boolean;
  publish: boolean;
  priceTable?: string;
}

const args = parseArgs(process.argv.slice(2));

if (args.checkRedaction) {
  if (!args.input) {
    console.error("atlas --check-redaction requires --in <atlas-out-dir>");
    process.exit(2);
  }
  const result = await checkAtlasRedaction(args.input);
  console.log(JSON.stringify({ command: "atlas", check_redaction: true, in: args.input, ...result }, null, 2));
  process.exit(result.ok ? 0 : 4);
}

if (args.publish) {
  console.error(
    "publishing a Hugging Face dataset requires a separate explicit opt-in after local generation and manual redaction review; this command only writes a local dataset",
  );
  process.exit(2);
}

if (!args.consent) {
  console.error("atlas requires --consent personal|permitted");
  process.exit(2);
}

const fixture = args.fixture ? await atlasFixturePaths() : undefined;
const sessions = await loadAtlasSessions({
  fixture: args.fixture,
  paths: args.paths.length > 0 ? args.paths : undefined,
  input: args.input,
});
const table = args.priceTable ? parsePriceTable(JSON.parse(await readFile(args.priceTable, "utf8"))) : DEFAULT_PRICE_TABLE;
const result = await runAtlas({
  sessions,
  outDir: args.out,
  consent: parseConsent(args.consent),
  corpusKind: args.corpus ?? (args.fixture ? "fixture" : "local-sessions"),
  exclusions: args.exclude,
  exclusionFile: args.excludeFile ?? fixture?.exclusions,
  acceptExclusions: args.acceptExclusions,
  reviewOnly: args.reviewExclusions || !args.acceptExclusions,
  priceTable: table,
});
console.log(JSON.stringify(result, null, 2));

function parseArgs(argv: string[]): Args {
  const parsed: Args = {
    paths: [],
    out: "atlas-out",
    fixture: false,
    exclude: [],
    acceptExclusions: false,
    reviewExclusions: false,
    checkRedaction: false,
    publish: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = () => {
      const value = argv[++i];
      if (!value) throw new Error(`missing value for ${arg}`);
      return value;
    };
    if (arg === "--in") parsed.input = next();
    else if (arg === "--path") parsed.paths.push(next());
    else if (arg === "--out") parsed.out = next();
    else if (arg === "--fixture") parsed.fixture = true;
    else if (arg === "--corpus") parsed.corpus = next() as AtlasCorpusKind;
    else if (arg === "--consent") parsed.consent = next();
    else if (arg === "--exclude") parsed.exclude.push(next());
    else if (arg === "--exclude-file") parsed.excludeFile = next();
    else if (arg === "--accept-exclusions") parsed.acceptExclusions = true;
    else if (arg === "--review-exclusions") parsed.reviewExclusions = true;
    else if (arg === "--check-redaction") parsed.checkRedaction = true;
    else if (arg === "--publish") parsed.publish = true;
    else if (arg === "--price-table") parsed.priceTable = next();
    else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: bun scripts/atlas.ts [--fixture] [--in store] [--path file] --consent personal|permitted --out dir`);
      process.exit(0);
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  return parsed;
}
