import type { DetectorId, Finding, HarnessName, Severity } from "../model/types";

export const EVAL_SCHEMA_VERSION = "tracekit.eval.v1";
export const SFT_SCHEMA_VERSION = "tracekit.sft.v1";
export const DPO_SCHEMA_VERSION = "tracekit.dpo.v1";

export const NEAR_DUPLICATE_JACCARD = 0.92;

export type ExportRole = "system" | "user" | "assistant" | "tool";

export interface ExportToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ExportMessage {
  role: ExportRole;
  content: string;
  step_id?: number;
  tool_calls?: ExportToolCall[];
  tool_call_id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
}

export interface ExportProvenance {
  session_id: string;
  trajectory_id: string;
  harness: HarnessName;
  source_path: string;
  parent_trajectory_id?: string;
  parent_reason?: string;
  chosen_trajectory_id?: string;
  rejected_trajectory_id?: string;
}

export interface EvalCheck {
  id: string;
  kind: "file_exists" | "file_contains" | "file_equals" | "path_absent" | "command_succeeds";
  path?: string;
  text?: string;
  command?: string;
}

export interface EvalFailure {
  detector: DetectorId;
  severity: Severity;
  trajectory_id: string;
  step_ids: number[];
  evidence: string;
  cluster_key: string;
}

export interface EvalEnvironmentHints {
  cwd?: string;
  files_read: string[];
  files_written: string[];
  commands: string[];
  missing_paths: string[];
}

export interface EvalCase {
  schema_version: typeof EVAL_SCHEMA_VERSION;
  id: string;
  kind: "failure" | "success";
  session_id: string;
  trajectory_id: string;
  harness: HarnessName;
  cwd?: string;
  instruction: string;
  failure?: EvalFailure;
  context: {
    preceding_steps: ExportMessage[];
    failure_step?: ExportMessage[];
  };
  environment: {
    cwd?: string;
    hints: EvalEnvironmentHints;
  };
  expected: {
    outcome: string;
    checks: EvalCheck[];
    gradable: boolean;
  };
  messages: ExportMessage[];
  quality: number;
  provenance: ExportProvenance;
}

export interface SftExample {
  schema_version: typeof SFT_SCHEMA_VERSION;
  id: string;
  messages: ExportMessage[];
  quality: number;
  provenance: ExportProvenance;
}

export interface DpoPair {
  schema_version: typeof DPO_SCHEMA_VERSION;
  id: string;
  prompt: ExportMessage[];
  chosen: ExportMessage[];
  rejected: ExportMessage[];
  quality: number;
  provenance: ExportProvenance;
}

export interface HarborTaskFiles {
  taskId: string;
  files: Record<string, string>;
  executables: string[];
}

export type FindingLike = Pick<Finding, "detector" | "severity" | "trajectoryId" | "stepIds" | "evidence" | "clusterKey">;
