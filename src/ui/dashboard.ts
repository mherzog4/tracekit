import { clusterFindings, type FailureCluster } from "../cluster/cluster";
import { commandOf, editPayload, isEditAction, isShellAction, pathOf } from "../detectors/pure";
import type { Finding, NormalizedAction, NormalizedSession, NormalizedStep } from "../model/types";
import { DEFAULT_PRICE_TABLE, type PriceTable } from "../report/prices";
import { buildWasteReport, type CostBreakdown } from "../report/waste";
import { unifiedDiff, type TextDiff } from "./diff";

const EXPLAIN_STEP_LIMIT = 8;
const TEXT_LIMIT = 400;

export interface ClusterWaste {
  wasted_tokens: number;
  cost: CostBreakdown;
}

export interface RankedCluster extends FailureCluster {
  dashboardId: string;
  rank: number;
  waste: ClusterWaste;
}

export interface ExplainAction {
  actionId: string;
  name: string;
  path?: string;
  command?: string;
  errored: boolean;
  output: string;
}

export interface ExplainStep {
  sessionId: string;
  trajectoryId: string;
  stepId: number;
  source: NormalizedStep["source"];
  text: string;
  actions: ExplainAction[];
}

export interface ClusterDetail {
  cluster: RankedCluster;
  explain_steps: ExplainStep[];
  diffs: TextDiff[];
}

export interface DashboardSnapshot {
  session_count: number;
  finding_count: number;
  cluster_count: number;
  clusters: RankedCluster[];
}

export function buildDashboard(
  sessions: NormalizedSession[],
  findingsFor: (session: NormalizedSession) => Finding[],
  table: PriceTable = DEFAULT_PRICE_TABLE,
): DashboardSnapshot {
  const findings = sessions.flatMap((session) => findingsFor(session));
  const clusters = rankClusters(sessions, clusterFindings(findings), table);
  return {
    session_count: sessions.length,
    finding_count: findings.length,
    cluster_count: clusters.length,
    clusters,
  };
}

export function rankClusters(
  sessions: NormalizedSession[],
  clusters: FailureCluster[],
  table: PriceTable = DEFAULT_PRICE_TABLE,
): RankedCluster[] {
  const ranked = clusters.map((cluster) => {
    const waste = buildWasteReport(sessions, cluster.findings, table);
    return {
      ...cluster,
      dashboardId: "",
      rank: 0,
      waste: {
        wasted_tokens: waste.totals.wasted_tokens,
        cost: waste.totals.cost,
      },
    };
  });
  ranked.sort(
    (a, b) =>
      b.count - a.count ||
      b.waste.wasted_tokens - a.waste.wasted_tokens ||
      b.waste.cost.known_usd - a.waste.cost.known_usd ||
      a.clusterId.localeCompare(b.clusterId),
  );
  return ranked.map((cluster, index) => ({ ...cluster, dashboardId: `c${index + 1}`, rank: index + 1 }));
}

export function clusterDetail(
  sessions: NormalizedSession[],
  cluster: RankedCluster,
): ClusterDetail {
  return {
    cluster,
    explain_steps: explainSteps(sessions, cluster),
    diffs: clusterDiffs(sessions, cluster),
  };
}

export function findCluster(snapshot: DashboardSnapshot, clusterId: string): RankedCluster | undefined {
  return snapshot.clusters.find((cluster) => cluster.dashboardId === clusterId || cluster.clusterId === clusterId);
}

export function clusterDiffs(sessions: NormalizedSession[], cluster: FailureCluster): TextDiff[] {
  const diffs: TextDiff[] = [];
  for (const finding of cluster.findings) {
    const located = locateFinding(sessions, finding);
    if (!located) continue;
    const { session, trajectory } = located;
    const steps = trajectory.steps.filter((step) => finding.stepIds.includes(step.stepId));
    const edits: Array<{ step: NormalizedStep; action: NormalizedAction }> = [];
    const commands: Array<{ step: NormalizedStep; action: NormalizedAction; command: string }> = [];
    for (const step of steps) {
      for (const action of step.actions) {
        if (finding.actionIds && finding.actionIds.length > 0 && !finding.actionIds.includes(action.actionId)) {
          continue;
        }
        if (isEditAction(action)) edits.push({ step, action });
        const command = commandOf(action);
        if (command && isShellAction(action)) commands.push({ step, action, command });
      }
    }
    const knownByPath = new Map<string, string>();
    for (const current of edits) {
      const payload = editPayload(current.action);
      const path = pathOf(current.action) ?? cluster.clusterKey;
      const before = payload.before ?? knownByPath.get(path) ?? "";
      const after = payload.after ?? "";
      if (payload.after !== undefined) knownByPath.set(path, payload.after);
      if (!before && !after) continue;
      diffs.push({
        path,
        kind: "edit",
        before,
        after,
        unified: unifiedDiff(before, after, path),
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepId: current.step.stepId,
        actionId: current.action.actionId,
      });
    }
    for (let i = 1; i < commands.length; i += 1) {
      const previous = commands[i - 1]!;
      const current = commands[i]!;
      diffs.push({
        path: current.command,
        kind: "command",
        before: previous.command,
        after: current.command,
        unified: unifiedDiff(previous.command, current.command, "command"),
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepId: current.step.stepId,
        actionId: current.action.actionId,
      });
    }
  }
  return diffs;
}

function explainSteps(sessions: NormalizedSession[], cluster: FailureCluster): ExplainStep[] {
  const steps: ExplainStep[] = [];
  const seen = new Set<string>();
  for (const finding of cluster.findings) {
    const located = locateFinding(sessions, finding);
    if (!located) continue;
    const { session, trajectory } = located;
    const wanted = new Set(finding.stepIds);
    const firstUser = trajectory.steps.find((step) => step.source === "user");
    if (firstUser) wanted.add(firstUser.stepId);
    for (const step of trajectory.steps) {
      if (!wanted.has(step.stepId)) continue;
      const key = `${session.sessionId}\0${trajectory.trajectoryId}\0${step.stepId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      steps.push({
        sessionId: session.sessionId,
        trajectoryId: trajectory.trajectoryId,
        stepId: step.stepId,
        source: step.source,
        text: clip(step.text),
        actions: step.actions.map((action) => ({
          actionId: action.actionId,
          name: action.name,
          path: pathOf(action),
          command: commandOf(action),
          errored: action.errored,
          output: clip(action.outputText),
        })),
      });
      if (steps.length >= EXPLAIN_STEP_LIMIT) return steps;
    }
  }
  return steps;
}

function locateFinding(sessions: NormalizedSession[], finding: Finding) {
  const session = sessions.find((item) => item.sessionId === finding.sessionId);
  const trajectory = session?.trajectories.find((item) => item.trajectoryId === finding.trajectoryId);
  if (!session || !trajectory) return undefined;
  return { session, trajectory };
}

function clip(text: string): string {
  if (text.length <= TEXT_LIMIT) return text;
  return `${text.slice(0, TEXT_LIMIT)}…`;
}
