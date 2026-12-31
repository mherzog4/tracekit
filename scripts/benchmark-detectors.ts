import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runDetectors } from "../src/detectors/index";
import type { DetectorId, NormalizedSession } from "../src/model/types";
import { DETECTOR_IDS } from "../src/model/types";

interface BenchCase {
  id: string;
  split: "synthetic" | "held-out";
  harness: string;
  kind: string;
  focus: string;
  expected: DetectorId[];
  notes: string;
  session: NormalizedSession;
}

interface Example {
  caseId: string;
  harness: string;
  kind: string;
  notes: string;
  evidence: string[];
}

interface DetectorMetrics {
  detector: DetectorId;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  precision: number;
  recall: number;
  f1: number;
  falsePositives: Example[];
  falseNegatives: Example[];
}

interface Thresholds {
  synthetic: { minPrecision: number; minRecall: number; minF1: number };
}

export interface BenchmarkReport {
  command: "benchmark:detectors";
  synthetic: SplitReport;
  heldOut: SplitReport;
  thresholds: Thresholds["synthetic"];
  passed: boolean;
}

interface SplitReport {
  cases: number;
  detectors: DetectorMetrics[];
}

export function runBenchmark(root = join(import.meta.dir, "..")): BenchmarkReport {
  const synthetic = loadCases(join(root, "benchmarks/detectors/synthetic.jsonl"));
  const heldOut = loadCases(join(root, "benchmarks/detectors/held-out.jsonl"));
  const thresholds = JSON.parse(readFileSync(join(root, "benchmarks/detectors/thresholds.json"), "utf8")) as Thresholds;
  const syntheticReport = score(synthetic);
  const heldOutReport = score(heldOut);
  const passed = syntheticReport.detectors.every(
    (item) =>
      item.precision >= thresholds.synthetic.minPrecision &&
      item.recall >= thresholds.synthetic.minRecall &&
      item.f1 >= thresholds.synthetic.minF1,
  );
  return {
    command: "benchmark:detectors",
    synthetic: syntheticReport,
    heldOut: heldOutReport,
    thresholds: thresholds.synthetic,
    passed,
  };
}

function score(cases: BenchCase[]): SplitReport {
  const detectors = DETECTOR_IDS.map((detector) => scoreDetector(detector, cases));
  return { cases: cases.length, detectors };
}

function scoreDetector(detector: DetectorId, cases: BenchCase[]): DetectorMetrics {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  const falsePositives: Example[] = [];
  const falseNegatives: Example[] = [];
  for (const item of cases) {
    const findings = runDetectors(item.session).filter((finding) => finding.detector === detector);
    const predicted = findings.length > 0;
    const expected = item.expected.includes(detector);
    if (predicted && expected) tp += 1;
    else if (predicted && !expected) {
      fp += 1;
      falsePositives.push(example(item, findings.map((finding) => finding.evidence)));
    } else if (!predicted && expected) {
      fn += 1;
      falseNegatives.push(example(item, []));
    } else tn += 1;
  }
  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { detector, tp, fp, fn, tn, precision, recall, f1, falsePositives, falseNegatives };
}

function example(item: BenchCase, evidence: string[]): Example {
  return { caseId: item.id, harness: item.harness, kind: item.kind, notes: item.notes, evidence };
}

function loadCases(path: string): BenchCase[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as BenchCase);
}

function main(): void {
  const report = runBenchmark();
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exit(1);
}

if (import.meta.main) main();
