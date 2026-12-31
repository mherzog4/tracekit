import { tokenTotal } from "../model/helpers";
import type { Finding, Metrics, NormalizedSession, NormalizedStep, NormalizedTrajectory } from "../model/types";
import { lookupPrice, type PriceTable } from "./prices";

export interface CostBreakdown {
  reported_usd: number;
  estimated_usd: number;
  unknown_tokens: number;
  unknown_steps: number;
  known_usd: number;
}

export interface WasteBucket {
  key: string;
  finding_count: number;
  wasted_tokens: number;
  cost: CostBreakdown;
}

export interface WasteReport {
  attribution: string;
  price_table_version: string;
  totals: {
    finding_count: number;
    wasted_tokens: number;
    cost: CostBreakdown;
  };
  by_failure_mode: WasteBucket[];
  by_harness: WasteBucket[];
  by_model: WasteBucket[];
}

export const WASTE_ATTRIBUTION = [
  "A step is wasted when at least one finding references it.",
  "Overlapping findings on the same step count that step once in the overall total.",
  "Per failure-mode rows may share a step; the cross-harness total still counts it once.",
  "Fork-prefix steps copied onto a child trajectory (originalTrajectoryId set) are counted only on the original trajectory.",
  "Findings with no step ids attribute the trajectory's non-prefix steps.",
  "Reported step cost is used when present; otherwise the versioned offline price table estimates cost from tokens and model.",
  "Unknown cost is reported separately and is never treated as zero dollars.",
].join(" ");

interface StepRef {
  session: NormalizedSession;
  trajectory: NormalizedTrajectory;
  step: NormalizedStep;
}

export function buildWasteReport(
  sessions: NormalizedSession[],
  findings: Finding[],
  table: PriceTable,
): WasteReport {
  const steps = indexSteps(sessions);
  const overall = new Map<string, StepRef>();
  const byMode = new Map<string, { findings: Finding[]; steps: Map<string, StepRef> }>();
  const byHarness = new Map<string, { findings: Finding[]; steps: Map<string, StepRef> }>();
  const byModel = new Map<string, { findings: Finding[]; steps: Map<string, StepRef> }>();

  for (const finding of findings) {
    const attributed = attributedSteps(finding, sessions, steps);
    for (const ref of attributed) overall.set(stepKey(ref), ref);
    addFinding(byMode, finding.detector, finding, attributed);
    addFinding(byHarness, findingHarness(finding, sessions), finding, attributed);
    const models = new Set(attributed.map((ref) => ref.step.model ?? ref.trajectory.model ?? "unknown"));
    if (models.size === 0) models.add(findingModel(finding, sessions));
    for (const model of models) {
      addFinding(
        byModel,
        model,
        finding,
        attributed.filter((ref) => (ref.step.model ?? ref.trajectory.model ?? "unknown") === model),
      );
    }
  }

  return {
    attribution: WASTE_ATTRIBUTION,
    price_table_version: table.version,
    totals: {
      finding_count: findings.length,
      wasted_tokens: sumTokens(overall),
      cost: sumCost(overall, table),
    },
    by_failure_mode: buckets(byMode, table),
    by_harness: buckets(byHarness, table),
    by_model: buckets(byModel, table),
  };
}

function indexSteps(sessions: NormalizedSession[]): Map<string, StepRef> {
  const map = new Map<string, StepRef>();
  for (const session of sessions) {
    for (const trajectory of session.trajectories) {
      for (const step of trajectory.steps) {
        map.set(`${session.sessionId}\0${trajectory.trajectoryId}\0${step.stepId}`, {
          session,
          trajectory,
          step,
        });
      }
    }
  }
  return map;
}

function attributedSteps(
  finding: Finding,
  sessions: NormalizedSession[],
  steps: Map<string, StepRef>,
): StepRef[] {
  const session = sessions.find((item) => item.sessionId === finding.sessionId);
  const trajectory = session?.trajectories.find((item) => item.trajectoryId === finding.trajectoryId);
  if (!session || !trajectory) return [];
  const ids = finding.stepIds.length > 0 ? finding.stepIds : trajectory.steps.map((step) => step.stepId);
  const out: StepRef[] = [];
  for (const stepId of ids) {
    const ref = steps.get(`${session.sessionId}\0${trajectory.trajectoryId}\0${stepId}`);
    if (!ref) continue;
    const resolved = resolveCopiedStep(ref, sessions, steps);
    if (resolved) out.push(resolved);
  }
  return out;
}

function resolveCopiedStep(
  ref: StepRef,
  sessions: NormalizedSession[],
  steps: Map<string, StepRef>,
): StepRef | undefined {
  const originalId = ref.step.originalTrajectoryId;
  if (!originalId) return ref;
  const session = sessions.find((item) => item.sessionId === ref.session.sessionId);
  const original = session?.trajectories.find((item) => item.trajectoryId === originalId);
  if (!session || !original) return ref;
  const match =
    original.steps.find((step) =>
      Boolean(ref.step.eventIds?.some((id) => step.eventIds?.includes(id))),
    ) ?? original.steps.find((step) => step.stepId === ref.step.stepId);
  if (!match) return ref;
  return steps.get(`${session.sessionId}\0${original.trajectoryId}\0${match.stepId}`) ?? ref;
}

function addFinding(
  map: Map<string, { findings: Finding[]; steps: Map<string, StepRef> }>,
  key: string,
  finding: Finding,
  steps: StepRef[],
): void {
  const bucket = map.get(key) ?? { findings: [] as Finding[], steps: new Map<string, StepRef>() };
  bucket.findings.push(finding);
  for (const step of steps) bucket.steps.set(stepKey(step), step);
  map.set(key, bucket);
}

function buckets(
  map: Map<string, { findings: Finding[]; steps: Map<string, StepRef> }>,
  table: PriceTable,
): WasteBucket[] {
  return [...map.entries()]
    .map(([key, value]) => ({
      key,
      finding_count: value.findings.length,
      wasted_tokens: sumTokens(value.steps),
      cost: sumCost(value.steps, table),
    }))
    .sort((a, b) => b.wasted_tokens - a.wasted_tokens || a.key.localeCompare(b.key));
}

function sumTokens(steps: Map<string, StepRef>): number {
  let total = 0;
  for (const ref of steps.values()) total += tokenTotal(ref.step);
  return total;
}

function sumCost(steps: Map<string, StepRef>, table: PriceTable): CostBreakdown {
  const cost: CostBreakdown = {
    reported_usd: 0,
    estimated_usd: 0,
    unknown_tokens: 0,
    unknown_steps: 0,
    known_usd: 0,
  };
  for (const ref of steps.values()) {
    const classified = classifyCost(ref, table);
    if (classified.kind === "reported") cost.reported_usd += classified.usd;
    else if (classified.kind === "estimated") cost.estimated_usd += classified.usd;
    else {
      cost.unknown_steps += 1;
      cost.unknown_tokens += tokenTotal(ref.step);
    }
  }
  cost.known_usd = cost.reported_usd + cost.estimated_usd;
  return cost;
}

function classifyCost(
  ref: StepRef,
  table: PriceTable,
): { kind: "reported" | "estimated" | "unknown"; usd: number } {
  const metrics = ref.step.metrics;
  if (metrics?.costUsd !== undefined) return { kind: "reported", usd: metrics.costUsd };
  const model = ref.step.model ?? ref.trajectory.model;
  const price = lookupPrice(table, model);
  if (!price || !metrics) return { kind: "unknown", usd: 0 };
  return { kind: "estimated", usd: estimateCost(metrics, price) };
}

function estimateCost(
  metrics: Metrics,
  price: { input: number; output: number; cacheRead: number; cacheWrite: number },
): number {
  const cacheRead = metrics.cacheReadTokens ?? 0;
  const cacheWrite = metrics.cacheWriteTokens ?? 0;
  const input = metrics.inputTokens ?? 0;
  const uncached = Math.max(0, input - cacheRead - cacheWrite);
  const output = metrics.outputTokens ?? 0;
  return (
    (uncached * price.input +
      cacheRead * price.cacheRead +
      cacheWrite * price.cacheWrite +
      output * price.output) /
    1_000_000
  );
}

function stepKey(ref: StepRef): string {
  return `${ref.session.sessionId}\0${ref.trajectory.trajectoryId}\0${ref.step.stepId}`;
}

function findingHarness(finding: Finding, sessions: NormalizedSession[]): string {
  return sessions.find((session) => session.sessionId === finding.sessionId)?.harness ?? "unknown";
}

function findingModel(finding: Finding, sessions: NormalizedSession[]): string {
  const session = sessions.find((item) => item.sessionId === finding.sessionId);
  const trajectory = session?.trajectories.find((item) => item.trajectoryId === finding.trajectoryId);
  return trajectory?.model ?? "unknown";
}
