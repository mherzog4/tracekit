export type Severity = "low" | "medium" | "high" | "critical"

export interface DetectorAction {
  action_id: string
  name: string
  arguments?: Record<string, unknown>
  output_text: string
  errored: boolean
  canonical_type?: string
  command?: string
  path?: string
  exit_code?: number
}

export interface DetectorStep {
  step_id: number
  source: "system" | "user" | "agent"
  text: string
  stop_reason?: string
  compaction: boolean
  compaction_summary?: string
  input_tokens?: number
  output_tokens?: number
  cost_usd?: number
  actions: DetectorAction[]
}

export interface DetectorTrajectory {
  trajectory_id: string
  session_id?: string
  parent_trajectory_id?: string
  parent_reason?: string
  status?: string
  harness?: string
  steps: DetectorStep[]
}

export interface DetectorDocument {
  trajectories: DetectorTrajectory[]
}

export interface FailureFinding {
  detector: DetectorId
  severity: Severity
  trajectory_id: string
  session_id?: string
  step_ids: number[]
  action_ids: string[]
  evidence: string
  cluster_key: string
}

export interface FailureCluster {
  detector: DetectorId
  cluster_key: string
  severity: Severity
  count: number
  trajectory_ids: string[]
  findings: FailureFinding[]
}

export const DETECTOR_IDS = [
  "shell_retry_loop",
  "edit_thrash",
  "context_rot_post_compaction",
  "hallucinated_path_or_tool",
  "verification_skip",
  "token_burn_no_progress",
  "subagent_orphan",
  "human_bailout",
] as const

export type DetectorId = (typeof DETECTOR_IDS)[number]

export type DetectorFn = (doc: DetectorDocument) => FailureFinding[]
