/** Plain ATIF v2.0 types shared by adapters, detectors, and the schema boundary. */

export type Timestamp = string
export type Extensions = Record<string, Record<string, unknown>>
export type DocumentType = "events" | "trajectories"
export type StepSource = "system" | "user" | "agent"
export type ActionExecutor = "client" | "environment" | "provider" | "external"

export interface Principal {
  identifier?: string
  extensions?: Extensions
}

export interface ErrorInfo {
  code?: string
  message?: string
  extensions?: Extensions
}

export interface RedactionInfo {
  strategy?: string
  reason?: string
  code?: string
  count?: number
  extensions?: Extensions
}

export interface TruncationInfo {
  original_bytes?: number
  strategy?: string
  blob?: BlobReference
  extensions?: Extensions
}

export interface FieldModification {
  truncation?: TruncationInfo
  redactions?: RedactionInfo[]
  extensions?: Extensions
}

export type ModifiedFields = Record<string, FieldModification>

export interface BlobReference {
  digest?: string
  uri?: string
  media_type: string
  size_bytes?: number
  filename?: string
}

export interface MediaSource extends BlobReference {
  duration_sec?: number
}

export interface ReasoningContent {
  text?: string
  summarized?: boolean
  signature?: string
}

export interface ContentPart {
  type?: string
  text?: string
  reasoning?: ReasoningContent
  data?: Record<string, unknown>
  source?: MediaSource
  action_id?: string
  modified_fields?: ModifiedFields
  extensions?: Extensions
}

export interface Citation {
  uri?: string
  title?: string
  cited_text?: string
  extensions?: Extensions
}

export interface CompactionInfo {
  trigger?: string
  boundary?: string
  event_id_start?: string
  event_id_end?: string
  step_id_start?: number
  step_id_end?: number
  summary?: string
  tokens_before?: number
  tokens_after?: number
  compaction_trajectory_id?: string
  extensions?: Extensions
}

export interface StepMetrics {
  input_tokens?: number
  output_tokens?: number
  cache_read_tokens?: number
  cache_write_tokens?: number
  reasoning_tokens?: number
  cost_usd?: number
  cost_source?: string
  retry_count?: number
  time_to_first_token_ms?: number
  duration_ms?: number
  response_id?: string
  prompt_token_ids?: number[]
  completion_token_ids?: number[]
  logprobs?: number[]
  granular?: GranularTokenUsage[]
  extensions?: Extensions
}

export interface FinalMetrics {
  total_input_tokens?: number
  total_output_tokens?: number
  total_cache_read_tokens?: number
  total_cache_write_tokens?: number
  total_reasoning_tokens?: number
  total_cost_usd?: number
  cost_source?: string
  total_steps?: number
  total_llm_calls?: number
  total_duration_ms?: number
  granular?: GranularTokenUsage[]
  extensions?: Extensions
}

export interface GranularTokenUsage {
  model_name?: string
  modality?: string
  input_tokens?: number
  output_tokens?: number
  cache_read_tokens?: number
  cache_write_tokens?: number
  reasoning_tokens?: number
  cost_usd?: number
}

export interface ModelMetadata {
  name?: string
  provider?: string
  version?: string
  reasoning_effort?: string
  reasoning_budget?: number
  context_window_tokens?: number
  supported_modalities?: string[]
  parameters?: Record<string, unknown>
  identifier?: string
  extensions?: Extensions
}

export interface ToolDefinition {
  name: string
  title?: string
  description?: string
  input_schema?: Record<string, unknown>
  output_schema?: Record<string, unknown>
  annotations?: Record<string, unknown>
  executor?: ActionExecutor
  mcp_server?: string
  identifier?: string
  extensions?: Extensions
}

export interface AgentMetadata {
  name: string
  version?: string
  role?: string
  identifier?: string
  model?: ModelMetadata
  system_instructions?: string
  skills?: unknown[]
  mcp_servers?: unknown[]
  subagents?: unknown[]
  tools?: ToolDefinition[]
  modified_fields?: ModifiedFields
  extensions?: Extensions
}

export interface EnvironmentDefinition {
  name?: string
  os?: string
  os_version?: string
  arch?: string
  cwd?: string
  shell?: string
  identifier?: string
  sandbox?: Record<string, unknown>
  vcs?: Record<string, unknown>
  extensions?: Extensions
}

export interface CanonicalMcpProvenance {
  server_name: string
  server_identifier?: string
  tool_name: string
}

export interface CanonicalAction {
  type?: string
  reason?: string
  mcp?: CanonicalMcpProvenance
  multi?: { actions: CanonicalAction[] }
  subagent?: Record<string, unknown>
  message_send?: Record<string, unknown>
  message_read?: Record<string, unknown>
  elicitation?: Record<string, unknown>
  timer?: Record<string, unknown>
  synthetic_context?: Record<string, unknown>
  task_status?: Record<string, unknown>
  task_list?: Record<string, unknown>
  task_stop?: Record<string, unknown>
  shell_command?: {
    task_id?: string
    cwd?: string
    command: string
    exit_code?: number
    timeout_sec?: number
  }
  shell_send_input?: Record<string, unknown>
  script_exec?: Record<string, unknown>
  file_read?: {
    scope?: string
    path: string
    line_start?: number
    line_end?: number
    digest?: string
  }
  file_write?: {
    scope?: string
    path: string
    operation?: "create" | "edit" | "append"
    diff?: string
    lines_added?: number
    lines_deleted?: number
    before_digest?: string
    after_digest?: string
  }
  file_search?: {
    scope?: string
    query: string
    directory?: string
    file_extensions?: string[]
  }
  file_list?: {
    scope?: string
    directory: string
    glob_pattern?: string
    recurse?: boolean
  }
  file_move?: Record<string, unknown>
  file_delete?: Record<string, unknown>
  search?: Record<string, unknown>
  web_fetch?: Record<string, unknown>
  skill_activate?: Record<string, unknown>
  skill_reference?: Record<string, unknown>
  skill_script?: Record<string, unknown>
  generate_media?: Record<string, unknown>
  extension?: Record<string, unknown>
  resource_discovery?: Record<string, unknown>
  extensions?: Extensions
}

export interface ApprovalInfo {
  decision: "approved" | "rejected" | "timeout"
  authority: "user" | "agent" | "policy"
  reason?: string
  reviewer?: string
  decision_time?: Timestamp
  extensions?: Extensions
}

export interface Action {
  action_id: string
  event_ids?: string[]
  type?: string
  parent_action_id?: string
  executor?: ActionExecutor
  environment_name?: string
  task_id?: string
  task_detached?: boolean
  errored?: boolean
  error?: ErrorInfo
  name: string
  uri?: string
  arguments?: Record<string, unknown>
  approval?: ApprovalInfo
  output?: ContentPart[]
  canonical?: CanonicalAction
  model?: ModelMetadata
  metrics?: StepMetrics
  start_time?: Timestamp
  end_time?: Timestamp
  modified_fields?: ModifiedFields
  extensions?: Extensions
}

export interface Step {
  step_id: number
  event_ids?: string[]
  original_trajectory_id?: string
  original_trajectory_reason?: string
  source: StepSource
  agent_name?: string
  start_time?: Timestamp
  end_time?: Timestamp
  model?: ModelMetadata
  compaction?: CompactionInfo
  content?: ContentPart[]
  actions?: Action[]
  citations?: Citation[]
  error?: ErrorInfo
  stop_reason?: string
  metrics?: StepMetrics
  modified_fields?: ModifiedFields
  extensions?: Extensions
}

export interface Trajectory {
  parent_trajectory_id?: string
  parent_reason?: string
  parent_event_id?: string
  parent_action_id?: string
  parent_step_id?: number
  parent_steps_excluded?: boolean
  ancestor_trajectory_ids?: string[]
  child_trajectory_ids?: string[]
  trajectory_depth?: number
  version?: string
  title?: string
  principal?: Principal
  status?: string
  error?: ErrorInfo
  start_time?: Timestamp
  end_time?: Timestamp
  agent: AgentMetadata
  environments?: EnvironmentDefinition[]
  step_count?: number
  first_step_id?: number
  final_metrics?: FinalMetrics
  tags?: string[]
  notes?: string
  modified_fields?: ModifiedFields
  extensions?: Extensions
}

export interface Session {
  title?: string
  principal?: Principal
  start_time?: Timestamp
  end_time?: Timestamp
  final_metrics?: FinalMetrics
  tags?: string[]
  extensions?: Extensions
}

export interface DocumentMeta {
  schema_version: "ATIF-v2.0"
  document_type: DocumentType
  create_time?: Timestamp
  manifest?: {
    sessions?: SessionRecord[]
    trajectories?: TrajectoryRecord[]
  }
  extensions?: Extensions
}

export interface MetaRecord {
  type: "meta"
  meta: DocumentMeta
}

export interface SessionRecord {
  type: "session"
  session_id: string
  session: Session
}

export interface TrajectoryRecord {
  type: "trajectory"
  session_id?: string
  trajectory_id: string
  trajectory: Trajectory
}

export interface StepRecord {
  type: "step"
  session_id?: string
  trajectory_id: string
  step: Step
}

export interface ExtensionPayload {
  namespace: string
  data: Record<string, unknown>
}

export interface ExtensionRecord {
  type: "extension"
  session_id?: string
  trajectory_id?: string
  extension: ExtensionPayload
}

export interface EventRecord {
  type: "event"
  session_id?: string
  trajectory_id?: string
  event: Record<string, unknown>
}

export type AtifRecord =
  | MetaRecord
  | SessionRecord
  | TrajectoryRecord
  | StepRecord
  | ExtensionRecord
  | EventRecord

export interface TrajectoryBundle {
  record: TrajectoryRecord
  steps: StepRecord[]
}

export interface AtifDocument {
  meta: DocumentMeta
  sessions: SessionRecord[]
  trajectories: TrajectoryBundle[]
  extensions: ExtensionRecord[]
}

export const TRACEKIT_FAILURES_NAMESPACE = "io.github.mherzog4.tracekit.failures"
export const TRACEKIT_SOURCE_NAMESPACE = "io.github.mherzog4.tracekit.source"

export const CANONICAL_VARIANTS = [
  "multi",
  "subagent",
  "message_send",
  "message_read",
  "elicitation",
  "timer",
  "synthetic_context",
  "task_status",
  "task_list",
  "task_stop",
  "shell_command",
  "shell_send_input",
  "script_exec",
  "file_read",
  "file_write",
  "file_search",
  "file_list",
  "file_move",
  "file_delete",
  "search",
  "web_fetch",
  "skill_activate",
  "skill_reference",
  "skill_script",
  "generate_media",
  "extension",
  "resource_discovery",
] as const
