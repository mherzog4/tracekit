import { Schema } from "effect";
import { ATIF_SCHEMA_VERSION } from "./constants";

const JsonObject = Schema.Record({ key: Schema.String, value: Schema.Unknown });

export const Timestamp = Schema.String.pipe(
  Schema.filter((value) => isRfc3339(value), {
    message: () => "expected RFC 3339 timestamp",
  }),
);

export const DocumentType = Schema.Literal("events", "trajectories");

export const DocumentMeta = Schema.Struct({
  schema_version: Schema.Literal(ATIF_SCHEMA_VERSION),
  document_type: DocumentType,
  create_time: Schema.optional(Timestamp),
  manifest: Schema.optional(JsonObject),
  extensions: Schema.optional(JsonObject),
});

export const MetaRecord = Schema.Struct({
  type: Schema.Literal("meta"),
  meta: DocumentMeta,
});

export const Session = Schema.Struct({
  title: Schema.optional(Schema.String),
  principal: Schema.optional(JsonObject),
  start_time: Schema.optional(Timestamp),
  end_time: Schema.optional(Timestamp),
  final_metrics: Schema.optional(JsonObject),
  tags: Schema.optional(Schema.Array(Schema.String)),
  extensions: Schema.optional(JsonObject),
});

export const SessionRecord = Schema.Struct({
  type: Schema.Literal("session"),
  session_id: Schema.String,
  session: Session,
});

export const AgentMetadata = Schema.Struct({
  name: Schema.String,
  version: Schema.optional(Schema.String),
  role: Schema.optional(Schema.String),
  identifier: Schema.optional(Schema.String),
  model: Schema.optional(JsonObject),
  system_instructions: Schema.optional(Schema.String),
  skills: Schema.optional(Schema.Array(JsonObject)),
  mcp_servers: Schema.optional(Schema.Array(JsonObject)),
  subagents: Schema.optional(Schema.Array(JsonObject)),
  tools: Schema.optional(Schema.Array(JsonObject)),
  modified_fields: Schema.optional(JsonObject),
  extensions: Schema.optional(JsonObject),
});

export const Trajectory = Schema.Struct({
  parent_trajectory_id: Schema.optional(Schema.String),
  parent_reason: Schema.optional(Schema.String),
  parent_event_id: Schema.optional(Schema.String),
  parent_action_id: Schema.optional(Schema.String),
  parent_step_id: Schema.optional(Schema.Number),
  parent_steps_excluded: Schema.optional(Schema.Boolean),
  ancestor_trajectory_ids: Schema.optional(Schema.Array(Schema.String)),
  child_trajectory_ids: Schema.optional(Schema.Array(Schema.String)),
  trajectory_depth: Schema.optional(Schema.Number),
  version: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  principal: Schema.optional(JsonObject),
  status: Schema.optional(Schema.String),
  error: Schema.optional(JsonObject),
  start_time: Schema.optional(Timestamp),
  end_time: Schema.optional(Timestamp),
  agent: Schema.optional(AgentMetadata),
  environments: Schema.optional(Schema.Array(JsonObject)),
  step_count: Schema.optional(Schema.Number),
  first_step_id: Schema.optional(Schema.Number),
  final_metrics: Schema.optional(JsonObject),
  tags: Schema.optional(Schema.Array(Schema.String)),
  notes: Schema.optional(Schema.String),
  modified_fields: Schema.optional(JsonObject),
  extensions: Schema.optional(JsonObject),
});

export const TrajectoryRecord = Schema.Struct({
  type: Schema.Literal("trajectory"),
  session_id: Schema.optional(Schema.String),
  trajectory_id: Schema.String,
  trajectory: Trajectory,
});

export const ContentPart = Schema.Struct({
  type: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  reasoning: Schema.optional(JsonObject),
  data: Schema.optional(JsonObject),
  source: Schema.optional(JsonObject),
  action_id: Schema.optional(Schema.String),
  modified_fields: Schema.optional(JsonObject),
  extensions: Schema.optional(JsonObject),
});

export const Action = Schema.Struct({
  action_id: Schema.String,
  event_ids: Schema.optional(Schema.Array(Schema.String)),
  type: Schema.optional(Schema.String),
  parent_action_id: Schema.optional(Schema.String),
  executor: Schema.optional(Schema.String),
  environment_name: Schema.optional(Schema.String),
  task_id: Schema.optional(Schema.String),
  task_detached: Schema.optional(Schema.Boolean),
  errored: Schema.optional(Schema.Boolean),
  error: Schema.optional(JsonObject),
  name: Schema.optional(Schema.String),
  uri: Schema.optional(Schema.String),
  arguments: Schema.optional(JsonObject),
  approval: Schema.optional(JsonObject),
  output: Schema.optional(Schema.Array(ContentPart)),
  canonical: Schema.optional(JsonObject),
  model: Schema.optional(JsonObject),
  metrics: Schema.optional(JsonObject),
  start_time: Schema.optional(Timestamp),
  end_time: Schema.optional(Timestamp),
  modified_fields: Schema.optional(JsonObject),
  extensions: Schema.optional(JsonObject),
});

export const Step = Schema.Struct({
  step_id: Schema.optional(Schema.Number),
  event_ids: Schema.optional(Schema.Array(Schema.String)),
  original_trajectory_id: Schema.optional(Schema.String),
  original_trajectory_reason: Schema.optional(Schema.String),
  source: Schema.Literal("system", "user", "agent"),
  agent_name: Schema.optional(Schema.String),
  start_time: Schema.optional(Timestamp),
  end_time: Schema.optional(Timestamp),
  model: Schema.optional(JsonObject),
  compaction: Schema.optional(JsonObject),
  content: Schema.optional(Schema.Array(ContentPart)),
  actions: Schema.optional(Schema.Array(Action)),
  citations: Schema.optional(Schema.Array(JsonObject)),
  error: Schema.optional(JsonObject),
  stop_reason: Schema.optional(Schema.String),
  metrics: Schema.optional(JsonObject),
  modified_fields: Schema.optional(JsonObject),
  extensions: Schema.optional(JsonObject),
});

export const StepRecord = Schema.Struct({
  type: Schema.Literal("step"),
  session_id: Schema.optional(Schema.String),
  trajectory_id: Schema.String,
  step: Step,
});

export const ExtensionPayload = Schema.Struct({
  namespace: Schema.String,
  data: JsonObject,
});

export const ExtensionRecord = Schema.Struct({
  type: Schema.Literal("extension"),
  session_id: Schema.optional(Schema.String),
  trajectory_id: Schema.optional(Schema.String),
  extension: ExtensionPayload,
});

export const TrajectoryEvent = Schema.Struct({
  event_id: Schema.String,
  branch: Schema.optional(JsonObject),
  seq: Schema.optional(Schema.Number),
  timestamp: Timestamp,
  response_id: Schema.optional(Schema.String),
  session: Schema.optional(JsonObject),
  trajectory: Schema.optional(JsonObject),
  step: Schema.optional(Step),
  action: Schema.optional(Action),
  extensions: Schema.optional(JsonObject),
});

export const EventRecord = Schema.Struct({
  type: Schema.Literal("event"),
  session_id: Schema.optional(Schema.String),
  trajectory_id: Schema.optional(Schema.String),
  event: TrajectoryEvent,
});

export const AtifRecord = Schema.Union(
  MetaRecord,
  EventRecord,
  SessionRecord,
  TrajectoryRecord,
  StepRecord,
  ExtensionRecord,
);

export type AtifRecord = Schema.Schema.Type<typeof AtifRecord>;
export type MetaRecord = Schema.Schema.Type<typeof MetaRecord>;
export type SessionRecord = Schema.Schema.Type<typeof SessionRecord>;
export type TrajectoryRecord = Schema.Schema.Type<typeof TrajectoryRecord>;
export type StepRecord = Schema.Schema.Type<typeof StepRecord>;
export type ExtensionRecord = Schema.Schema.Type<typeof ExtensionRecord>;
export type EventRecord = Schema.Schema.Type<typeof EventRecord>;

export function isRfc3339(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

export function isExtensionNamespace(value: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return true;
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(value);
}
