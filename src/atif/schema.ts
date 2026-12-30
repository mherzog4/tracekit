import { Schema } from "effect"

const NonEmpty = Schema.String.pipe(Schema.minLength(1))
const JsonObject = Schema.Record({ key: Schema.String, value: Schema.Unknown })
const Extensions = Schema.Record({
  key: Schema.String,
  value: Schema.Record({ key: Schema.String, value: Schema.Unknown }),
})

export const TimestampSchema = Schema.String.pipe(
  Schema.pattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/),
)

const Principal = Schema.Struct({
  identifier: Schema.optional(NonEmpty),
  extensions: Schema.optional(Extensions),
})

const ErrorInfo = Schema.Struct({
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  extensions: Schema.optional(Extensions),
})

const BlobReference = Schema.Struct({
  digest: Schema.optional(Schema.String),
  uri: Schema.optional(Schema.String),
  media_type: NonEmpty,
  size_bytes: Schema.optional(Schema.Number),
  filename: Schema.optional(Schema.String),
})

const MediaSource = Schema.Struct({
  digest: Schema.optional(Schema.String),
  uri: Schema.optional(Schema.String),
  media_type: NonEmpty,
  size_bytes: Schema.optional(Schema.Number),
  filename: Schema.optional(Schema.String),
  duration_sec: Schema.optional(Schema.Number),
})

const ReasoningContent = Schema.Struct({
  text: Schema.optional(Schema.String),
  summarized: Schema.optional(Schema.Boolean),
  signature: Schema.optional(Schema.String),
})

const RedactionInfo = Schema.Struct({
  strategy: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  code: Schema.optional(Schema.String),
  count: Schema.optional(Schema.Number),
  extensions: Schema.optional(Extensions),
})

const TruncationInfo = Schema.Struct({
  original_bytes: Schema.optional(Schema.Number),
  strategy: Schema.optional(Schema.String),
  blob: Schema.optional(BlobReference),
  extensions: Schema.optional(Extensions),
})

const FieldModification = Schema.Struct({
  truncation: Schema.optional(TruncationInfo),
  redactions: Schema.optional(Schema.Array(RedactionInfo)),
  extensions: Schema.optional(Extensions),
})

const ModifiedFields = Schema.Record({ key: Schema.String, value: FieldModification })

export const ContentPartSchema = Schema.Struct({
  type: Schema.optional(
    Schema.Literal("text", "reasoning", "data", "image", "audio", "video", "document", "action"),
  ),
  text: Schema.optional(Schema.String),
  reasoning: Schema.optional(ReasoningContent),
  data: Schema.optional(JsonObject),
  source: Schema.optional(MediaSource),
  action_id: Schema.optional(NonEmpty),
  modified_fields: Schema.optional(ModifiedFields),
  extensions: Schema.optional(Extensions),
})

const Citation = Schema.Struct({
  uri: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  cited_text: Schema.optional(Schema.String),
  extensions: Schema.optional(Extensions),
})

const CompactionInfo = Schema.Struct({
  trigger: Schema.optional(Schema.String),
  boundary: Schema.optional(Schema.String),
  event_id_start: Schema.optional(Schema.String),
  event_id_end: Schema.optional(Schema.String),
  step_id_start: Schema.optional(Schema.Number),
  step_id_end: Schema.optional(Schema.Number),
  summary: Schema.optional(Schema.String),
  tokens_before: Schema.optional(Schema.Number),
  tokens_after: Schema.optional(Schema.Number),
  compaction_trajectory_id: Schema.optional(Schema.String),
  extensions: Schema.optional(Extensions),
})

const GranularTokenUsage = Schema.Struct({
  model_name: Schema.optional(Schema.String),
  modality: Schema.optional(Schema.String),
  input_tokens: Schema.optional(Schema.Number),
  output_tokens: Schema.optional(Schema.Number),
  cache_read_tokens: Schema.optional(Schema.Number),
  cache_write_tokens: Schema.optional(Schema.Number),
  reasoning_tokens: Schema.optional(Schema.Number),
  cost_usd: Schema.optional(Schema.Number),
})

export const StepMetricsSchema = Schema.Struct({
  input_tokens: Schema.optional(Schema.Number),
  output_tokens: Schema.optional(Schema.Number),
  cache_read_tokens: Schema.optional(Schema.Number),
  cache_write_tokens: Schema.optional(Schema.Number),
  reasoning_tokens: Schema.optional(Schema.Number),
  cost_usd: Schema.optional(Schema.Number),
  cost_source: Schema.optional(Schema.String),
  retry_count: Schema.optional(Schema.Number),
  time_to_first_token_ms: Schema.optional(Schema.Number),
  duration_ms: Schema.optional(Schema.Number),
  response_id: Schema.optional(Schema.String),
  prompt_token_ids: Schema.optional(Schema.Array(Schema.Number)),
  completion_token_ids: Schema.optional(Schema.Array(Schema.Number)),
  logprobs: Schema.optional(Schema.Array(Schema.Number)),
  granular: Schema.optional(Schema.Array(GranularTokenUsage)),
  extensions: Schema.optional(Extensions),
})

const FinalMetrics = Schema.Struct({
  total_input_tokens: Schema.optional(Schema.Number),
  total_output_tokens: Schema.optional(Schema.Number),
  total_cache_read_tokens: Schema.optional(Schema.Number),
  total_cache_write_tokens: Schema.optional(Schema.Number),
  total_reasoning_tokens: Schema.optional(Schema.Number),
  total_cost_usd: Schema.optional(Schema.Number),
  cost_source: Schema.optional(Schema.String),
  total_steps: Schema.optional(Schema.Number),
  total_llm_calls: Schema.optional(Schema.Number),
  total_duration_ms: Schema.optional(Schema.Number),
  granular: Schema.optional(Schema.Array(GranularTokenUsage)),
  extensions: Schema.optional(Extensions),
})

const ModelMetadata = Schema.Struct({
  name: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  reasoning_effort: Schema.optional(Schema.String),
  reasoning_budget: Schema.optional(Schema.Number),
  context_window_tokens: Schema.optional(Schema.Number),
  supported_modalities: Schema.optional(Schema.Array(Schema.String)),
  parameters: Schema.optional(JsonObject),
  identifier: Schema.optional(Schema.String),
  extensions: Schema.optional(Extensions),
})

const ToolDefinition = Schema.Struct({
  name: NonEmpty,
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  input_schema: Schema.optional(JsonObject),
  output_schema: Schema.optional(JsonObject),
  annotations: Schema.optional(JsonObject),
  executor: Schema.optional(Schema.Literal("client", "environment", "provider", "external")),
  mcp_server: Schema.optional(Schema.String),
  identifier: Schema.optional(Schema.String),
  extensions: Schema.optional(Extensions),
})

const AgentMetadata = Schema.Struct({
  name: NonEmpty,
  version: Schema.optional(Schema.String),
  role: Schema.optional(Schema.String),
  identifier: Schema.optional(Schema.String),
  model: Schema.optional(ModelMetadata),
  system_instructions: Schema.optional(Schema.String),
  skills: Schema.optional(Schema.Array(Schema.Unknown)),
  mcp_servers: Schema.optional(Schema.Array(Schema.Unknown)),
  subagents: Schema.optional(Schema.Array(Schema.Unknown)),
  tools: Schema.optional(Schema.Array(ToolDefinition)),
  modified_fields: Schema.optional(ModifiedFields),
  extensions: Schema.optional(Extensions),
})

const EnvironmentDefinition = Schema.Struct({
  name: Schema.optional(Schema.String),
  os: Schema.optional(Schema.String),
  os_version: Schema.optional(Schema.String),
  arch: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  shell: Schema.optional(Schema.String),
  identifier: Schema.optional(Schema.String),
  sandbox: Schema.optional(JsonObject),
  vcs: Schema.optional(JsonObject),
  extensions: Schema.optional(Extensions),
})

const CanonicalMcp = Schema.Struct({
  server_name: NonEmpty,
  server_identifier: Schema.optional(Schema.String),
  tool_name: NonEmpty,
})

const CanonicalShellCommand = Schema.Struct({
  task_id: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  command: Schema.String,
  exit_code: Schema.optional(Schema.Number),
  timeout_sec: Schema.optional(Schema.Number),
})

const CanonicalFileRead = Schema.Struct({
  scope: Schema.optional(Schema.String),
  path: NonEmpty,
  line_start: Schema.optional(Schema.Number),
  line_end: Schema.optional(Schema.Number),
  digest: Schema.optional(Schema.String),
})

const CanonicalFileWrite = Schema.Struct({
  scope: Schema.optional(Schema.String),
  path: NonEmpty,
  operation: Schema.optional(Schema.Literal("create", "edit", "append")),
  diff: Schema.optional(Schema.String),
  lines_added: Schema.optional(Schema.Number),
  lines_deleted: Schema.optional(Schema.Number),
  before_digest: Schema.optional(Schema.String),
  after_digest: Schema.optional(Schema.String),
})

export const CanonicalActionSchema = Schema.Struct({
  type: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  mcp: Schema.optional(CanonicalMcp),
  multi: Schema.optional(Schema.Struct({ actions: Schema.Array(Schema.Unknown) })),
  subagent: Schema.optional(JsonObject),
  message_send: Schema.optional(JsonObject),
  message_read: Schema.optional(JsonObject),
  elicitation: Schema.optional(JsonObject),
  timer: Schema.optional(JsonObject),
  synthetic_context: Schema.optional(JsonObject),
  task_status: Schema.optional(JsonObject),
  task_list: Schema.optional(JsonObject),
  task_stop: Schema.optional(JsonObject),
  shell_command: Schema.optional(CanonicalShellCommand),
  shell_send_input: Schema.optional(JsonObject),
  script_exec: Schema.optional(JsonObject),
  file_read: Schema.optional(CanonicalFileRead),
  file_write: Schema.optional(CanonicalFileWrite),
  file_search: Schema.optional(JsonObject),
  file_list: Schema.optional(JsonObject),
  file_move: Schema.optional(JsonObject),
  file_delete: Schema.optional(JsonObject),
  search: Schema.optional(JsonObject),
  web_fetch: Schema.optional(JsonObject),
  skill_activate: Schema.optional(JsonObject),
  skill_reference: Schema.optional(JsonObject),
  skill_script: Schema.optional(JsonObject),
  generate_media: Schema.optional(JsonObject),
  extension: Schema.optional(JsonObject),
  resource_discovery: Schema.optional(JsonObject),
  extensions: Schema.optional(Extensions),
})

const ApprovalInfo = Schema.Struct({
  decision: Schema.Literal("approved", "rejected", "timeout"),
  authority: Schema.Literal("user", "agent", "policy"),
  reason: Schema.optional(Schema.String),
  reviewer: Schema.optional(Schema.String),
  decision_time: Schema.optional(TimestampSchema),
  extensions: Schema.optional(Extensions),
})

export const ActionSchema = Schema.Struct({
  action_id: NonEmpty,
  event_ids: Schema.optional(Schema.Array(NonEmpty)),
  type: Schema.optional(Schema.String),
  parent_action_id: Schema.optional(NonEmpty),
  executor: Schema.optional(Schema.Literal("client", "environment", "provider", "external")),
  environment_name: Schema.optional(NonEmpty),
  task_id: Schema.optional(Schema.String),
  task_detached: Schema.optional(Schema.Boolean),
  errored: Schema.optional(Schema.Boolean),
  error: Schema.optional(ErrorInfo),
  name: NonEmpty,
  uri: Schema.optional(Schema.String),
  arguments: Schema.optional(JsonObject),
  approval: Schema.optional(ApprovalInfo),
  output: Schema.optional(Schema.Array(ContentPartSchema)),
  canonical: Schema.optional(CanonicalActionSchema),
  model: Schema.optional(ModelMetadata),
  metrics: Schema.optional(StepMetricsSchema),
  start_time: Schema.optional(TimestampSchema),
  end_time: Schema.optional(TimestampSchema),
  modified_fields: Schema.optional(ModifiedFields),
  extensions: Schema.optional(Extensions),
})

export const StepSchema = Schema.Struct({
  step_id: Schema.Number,
  event_ids: Schema.optional(Schema.Array(NonEmpty)),
  original_trajectory_id: Schema.optional(Schema.String),
  original_trajectory_reason: Schema.optional(Schema.String),
  source: Schema.Literal("system", "user", "agent"),
  agent_name: Schema.optional(Schema.String),
  start_time: Schema.optional(TimestampSchema),
  end_time: Schema.optional(TimestampSchema),
  model: Schema.optional(ModelMetadata),
  compaction: Schema.optional(CompactionInfo),
  content: Schema.optional(Schema.Array(ContentPartSchema)),
  actions: Schema.optional(Schema.Array(ActionSchema)),
  citations: Schema.optional(Schema.Array(Citation)),
  error: Schema.optional(ErrorInfo),
  stop_reason: Schema.optional(Schema.String),
  metrics: Schema.optional(StepMetricsSchema),
  modified_fields: Schema.optional(ModifiedFields),
  extensions: Schema.optional(Extensions),
})

export const TrajectorySchema = Schema.Struct({
  parent_trajectory_id: Schema.optional(NonEmpty),
  parent_reason: Schema.optional(NonEmpty),
  parent_event_id: Schema.optional(NonEmpty),
  parent_action_id: Schema.optional(NonEmpty),
  parent_step_id: Schema.optional(Schema.Number),
  parent_steps_excluded: Schema.optional(Schema.Boolean),
  ancestor_trajectory_ids: Schema.optional(Schema.Array(NonEmpty)),
  child_trajectory_ids: Schema.optional(Schema.Array(NonEmpty)),
  trajectory_depth: Schema.optional(Schema.Number),
  version: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  principal: Schema.optional(Principal),
  status: Schema.optional(NonEmpty),
  error: Schema.optional(ErrorInfo),
  start_time: Schema.optional(TimestampSchema),
  end_time: Schema.optional(TimestampSchema),
  agent: AgentMetadata,
  environments: Schema.optional(Schema.Array(EnvironmentDefinition)),
  step_count: Schema.optional(Schema.Number),
  first_step_id: Schema.optional(Schema.Number),
  final_metrics: Schema.optional(FinalMetrics),
  tags: Schema.optional(Schema.Array(Schema.String)),
  notes: Schema.optional(Schema.String),
  modified_fields: Schema.optional(ModifiedFields),
  extensions: Schema.optional(Extensions),
})

const SessionSchema = Schema.Struct({
  title: Schema.optional(Schema.String),
  principal: Schema.optional(Principal),
  start_time: Schema.optional(TimestampSchema),
  end_time: Schema.optional(TimestampSchema),
  final_metrics: Schema.optional(FinalMetrics),
  tags: Schema.optional(Schema.Array(Schema.String)),
  extensions: Schema.optional(Extensions),
})

export const DocumentMetaSchema = Schema.Struct({
  schema_version: Schema.Literal("ATIF-v2.0"),
  document_type: Schema.Literal("events", "trajectories"),
  create_time: Schema.optional(TimestampSchema),
  manifest: Schema.optional(
    Schema.Struct({
      sessions: Schema.optional(Schema.Array(Schema.Unknown)),
      trajectories: Schema.optional(Schema.Array(Schema.Unknown)),
    }),
  ),
  extensions: Schema.optional(Extensions),
})

export const MetaRecordSchema = Schema.Struct({
  type: Schema.Literal("meta"),
  meta: DocumentMetaSchema,
})

export const SessionRecordSchema = Schema.Struct({
  type: Schema.Literal("session"),
  session_id: NonEmpty,
  session: SessionSchema,
})

export const TrajectoryRecordSchema = Schema.Struct({
  type: Schema.Literal("trajectory"),
  session_id: Schema.optional(NonEmpty),
  trajectory_id: NonEmpty,
  trajectory: TrajectorySchema,
})

export const StepRecordSchema = Schema.Struct({
  type: Schema.Literal("step"),
  session_id: Schema.optional(NonEmpty),
  trajectory_id: NonEmpty,
  step: StepSchema,
})

export const ExtensionRecordSchema = Schema.Struct({
  type: Schema.Literal("extension"),
  session_id: Schema.optional(NonEmpty),
  trajectory_id: Schema.optional(NonEmpty),
  extension: Schema.Struct({
    namespace: NonEmpty,
    data: JsonObject,
  }),
})

const EventBranch = Schema.Struct({
  after_event_id: Schema.optional(NonEmpty),
  reason: Schema.optional(Schema.String),
})

const TrajectoryEventSchema = Schema.Struct({
  event_id: NonEmpty,
  branch: Schema.optional(EventBranch),
  seq: Schema.optional(Schema.Number),
  timestamp: TimestampSchema,
  response_id: Schema.optional(NonEmpty),
  session: Schema.optional(JsonObject),
  trajectory: Schema.optional(JsonObject),
  step: Schema.optional(JsonObject),
  action: Schema.optional(JsonObject),
  extensions: Schema.optional(Extensions),
})

export const EventRecordSchema = Schema.Struct({
  type: Schema.Literal("event"),
  session_id: Schema.optional(NonEmpty),
  trajectory_id: Schema.optional(NonEmpty),
  event: TrajectoryEventSchema,
})

export const AtifRecordSchema = Schema.Union(
  MetaRecordSchema,
  SessionRecordSchema,
  TrajectoryRecordSchema,
  StepRecordSchema,
  ExtensionRecordSchema,
  EventRecordSchema,
)

export const STRICT_PARSE_OPTIONS = {
  onExcessProperty: "error" as const,
  errors: "all" as const,
}
