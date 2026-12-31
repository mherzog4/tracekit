export type HarnessName = "claude-code" | "codex-cli" | "pi" | "opencode" | "cursor" | "devin" | "unknown";

export type StepSource = "system" | "user" | "agent";

export type Severity = "low" | "medium" | "high" | "critical";

export type DetectorId =
  | "shell_retry_loop"
  | "edit_thrash"
  | "context_rot_post_compaction"
  | "hallucinated_path_or_tool"
  | "verification_skip"
  | "token_burn_no_progress"
  | "subagent_orphan"
  | "human_bailout";

export interface Metrics {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  costUsd?: number;
  costSource?: string;
}

export interface NormalizedAction {
  actionId: string;
  name: string;
  arguments: Record<string, unknown>;
  outputText: string;
  errored: boolean;
  canonicalType?: string;
  command?: string;
  path?: string;
  exitCode?: number;
  childTrajectoryId?: string;
}

export interface CompactionMark {
  trigger?: string;
  summary?: string;
  tokensBefore?: number;
  tokensAfter?: number;
}

export interface NormalizedStep {
  stepId: number;
  source: StepSource;
  text: string;
  reasoning?: string;
  actions: NormalizedAction[];
  metrics?: Metrics;
  compaction?: CompactionMark;
  /** pi `/tree` branch summaries. Distinct from compaction so detectors do not open a compaction window. */
  branchSummary?: { summary?: string; fromId?: string };
  model?: string;
  stopReason?: string;
  startTime?: string;
  endTime?: string;
  eventIds?: string[];
  originalTrajectoryId?: string;
  originalTrajectoryReason?: string;
}

export interface NormalizedTrajectory {
  trajectoryId: string;
  sessionId: string;
  harness: HarnessName;
  cwd?: string;
  model?: string;
  agentName?: string;
  parentTrajectoryId?: string;
  parentReason?: string;
  parentStepId?: number;
  parentStepsExcluded?: boolean;
  steps: NormalizedStep[];
  status?: string;
  sourcePath: string;
  childTrajectoryIds?: string[];
  startTime?: string;
  endTime?: string;
}

export interface SessionDiagnostics {
  tornFinalLine: boolean;
  skippedBlank: number;
  skippedMalformed: number;
  warnings: string[];
}

export interface NormalizedSession {
  sessionId: string;
  harness: HarnessName;
  cwd?: string;
  sourcePath: string;
  trajectories: NormalizedTrajectory[];
  diagnostics?: SessionDiagnostics;
}

export interface Finding {
  id: string;
  detector: DetectorId;
  severity: Severity;
  sessionId: string;
  trajectoryId: string;
  stepIds: number[];
  actionIds?: string[];
  evidence: string;
  clusterKey: string;
  details?: Record<string, unknown>;
}

export interface Detector {
  id: DetectorId;
  detect: (session: NormalizedSession) => Finding[];
}

export const DETECTOR_IDS: readonly DetectorId[] = [
  "shell_retry_loop",
  "edit_thrash",
  "context_rot_post_compaction",
  "hallucinated_path_or_tool",
  "verification_skip",
  "token_burn_no_progress",
  "subagent_orphan",
  "human_bailout",
] as const;
