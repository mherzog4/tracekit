import { Either, ParseResult, Schema } from "effect";
import { CANONICAL_VARIANT_KEYS } from "./canonical";
import {
  ATIF_DOCUMENT_TYPE_EVENTS,
  ATIF_DOCUMENT_TYPE_TRAJECTORIES,
  ATIF_SCHEMA_VERSION,
} from "./constants";
import { validateOfficialAtifRecord } from "./official-schema";
import {
  AtifRecord,
  isExtensionNamespace,
  type EventRecord,
  type ExtensionRecord,
  type MetaRecord,
  type SessionRecord,
  type StepRecord,
  type TrajectoryRecord,
} from "./schema";

export interface ValidationIssue {
  line: number;
  code: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  documentType?: "events" | "trajectories";
  issues: ValidationIssue[];
  records: AtifRecord[];
}

const decodeRecord = Schema.decodeUnknownEither(AtifRecord, { errors: "all" });

export function validateAtifJsonl(
  text: string,
  options: { strict?: boolean; allowTornFinalLine?: boolean } = {},
): ValidationResult {
  const strict = options.strict ?? true;
  const allowTornFinalLine = options.allowTornFinalLine ?? false;
  const issues: ValidationIssue[] = [];
  const records: AtifRecord[] = [];
  const rawLines = text.split(/\r?\n/);
  const lines = rawLines[rawLines.length - 1] === "" ? rawLines.slice(0, -1) : rawLines;

  if (lines.length === 0) {
    return {
      ok: false,
      issues: [{ line: 1, code: "empty", message: "ATIF document is empty" }],
      records,
    };
  }

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      issues.push({ line: lineNo, code: "blank_line", message: "blank NDJSON line" });
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      const isLast = i === lines.length - 1;
      if (allowTornFinalLine && isLast) {
        continue;
      }
      issues.push({ line: lineNo, code: "json", message: "line is not valid JSON" });
      continue;
    }
    const decoded = decodeRecord(parsed);
    if (Either.isLeft(decoded)) {
      issues.push({
        line: lineNo,
        code: "schema",
        message: formatParseError(decoded.left),
      });
      continue;
    }
    if (strict) {
      const official = validateOfficialAtifRecord(parsed);
      if (official) {
        issues.push({
          line: lineNo,
          code: "official_schema",
          message: official,
        });
      }
    }
    records.push(parsed as AtifRecord);
  }

  if (records.length === 0) {
    return { ok: false, issues, records };
  }

  const header = records[0];
  if (!header || header.type !== "meta") {
    issues.push({
      line: 1,
      code: "header",
      message: "line 1 MUST be a meta record",
    });
    return { ok: false, issues, records };
  }

  if (header.meta.schema_version !== ATIF_SCHEMA_VERSION) {
    issues.push({
      line: 1,
      code: "schema_version",
      message: `schema_version MUST be ${ATIF_SCHEMA_VERSION}`,
    });
  }

  const documentType = header.meta.document_type;
  if (documentType === ATIF_DOCUMENT_TYPE_TRAJECTORIES) {
    validateTrajectories(records, issues, strict);
  } else if (documentType === ATIF_DOCUMENT_TYPE_EVENTS) {
    validateEvents(records, issues, strict);
  }

  return {
    ok: issues.length === 0,
    documentType,
    issues,
    records,
  };
}

function validateTrajectories(
  records: AtifRecord[],
  issues: ValidationIssue[],
  strict: boolean,
): void {
  const sessions = new Map<string, number>();
  const trajectories = new Map<string, { line: number; record: TrajectoryRecord }>();
  const stepsByTrajectory = new Map<string, StepRecord[]>();
  const actionIds = new Map<string, Set<string>>();

  for (let i = 1; i < records.length; i++) {
    const record = records[i]!;
    const line = i + 1;
    if (record.type === "meta") {
      issues.push({
        line,
        code: "meta_repeat",
        message: "trajectories documents MUST NOT contain meta records after line 1",
      });
      continue;
    }
    if (record.type === "event") {
      issues.push({
        line,
        code: "event_in_trajectories",
        message: "trajectories documents MUST NOT contain event records",
      });
      continue;
    }
    if (record.type === "session") {
      if (sessions.has(record.session_id)) {
        issues.push({
          line,
          code: "duplicate_session",
          message: `duplicate session_id ${record.session_id}`,
        });
      }
      sessions.set(record.session_id, line);
      continue;
    }
    if (record.type === "trajectory") {
      if (trajectories.has(record.trajectory_id)) {
        issues.push({
          line,
          code: "duplicate_trajectory",
          message: `duplicate trajectory_id ${record.trajectory_id}`,
        });
      }
      if (record.session_id && !sessions.has(record.session_id) && sessions.size > 0) {
        issues.push({
          line,
          code: "session_order",
          message: `session ${record.session_id} MUST precede trajectories that reference it`,
        });
      }
      if (strict && !record.trajectory.agent?.name) {
        issues.push({
          line,
          code: "agent_required",
          message: "trajectory.agent.name is required on full trajectory body records",
        });
      }
      if (
        record.trajectory.parent_steps_excluded === true &&
        record.trajectory.parent_trajectory_id &&
        !trajectories.has(record.trajectory.parent_trajectory_id)
      ) {
        issues.push({
          line,
          code: "delta_parent",
          message: "parent_steps_excluded requires parent trajectory earlier in the file",
        });
      }
      trajectories.set(record.trajectory_id, { line, record });
      stepsByTrajectory.set(record.trajectory_id, []);
      actionIds.set(record.trajectory_id, new Set());
      continue;
    }
    if (record.type === "step") {
      const parent = trajectories.get(record.trajectory_id);
      if (!parent) {
        issues.push({
          line,
          code: "step_before_trajectory",
          message: `step references unknown or later trajectory ${record.trajectory_id}`,
        });
        continue;
      }
      if (
        record.session_id &&
        parent.record.session_id &&
        record.session_id !== parent.record.session_id
      ) {
        issues.push({
          line,
          code: "session_mismatch",
          message: "step session_id MUST match parent trajectory session_id",
        });
      }
      if (strict && record.step.step_id === undefined) {
        issues.push({
          line,
          code: "step_id",
          message: "step_id is required in trajectories documents",
        });
      }
      validateStepShape(record, line, issues, strict);
      const bucket = stepsByTrajectory.get(record.trajectory_id) ?? [];
      bucket.push(record);
      stepsByTrajectory.set(record.trajectory_id, bucket);
      const ids = actionIds.get(record.trajectory_id) ?? new Set<string>();
      for (const action of record.step.actions ?? []) {
        if (ids.has(action.action_id)) {
          issues.push({
            line,
            code: "duplicate_action",
            message: `action_id ${action.action_id} MUST be unique within trajectory`,
          });
        }
        ids.add(action.action_id);
        if (strict && !action.name) {
          issues.push({
            line,
            code: "action_name",
            message: `action ${action.action_id} requires name in trajectories documents`,
          });
        }
        validateCanonical(action.canonical, action.action_id, line, issues, strict);
        validateMetrics(action.metrics, line, issues);
        for (const part of action.output ?? []) {
          validateContentPart(part, line, issues, strict, false);
        }
      }
      actionIds.set(record.trajectory_id, ids);
      validateMetrics(record.step.metrics, line, issues);
      continue;
    }
    if (record.type === "extension") {
      validateExtension(record, line, issues);
    }
  }

  for (const [trajectoryId, steps] of stepsByTrajectory) {
    const traj = trajectories.get(trajectoryId)?.record.trajectory;
    if (steps.length === 0) continue;
    const first = steps[0]?.step.step_id;
    const expectedFirst = traj?.first_step_id ?? first ?? 1;
    if (first !== undefined && first !== expectedFirst) {
      issues.push({
        line: trajectories.get(trajectoryId)?.line ?? 0,
        code: "first_step_id",
        message: `trajectory ${trajectoryId} first step_id ${first} != first_step_id ${expectedFirst}`,
      });
    }
    for (let i = 1; i < steps.length; i++) {
      const prev = steps[i - 1]?.step.step_id;
      const curr = steps[i]?.step.step_id;
      if (prev !== undefined && curr !== undefined && curr !== prev + 1) {
        issues.push({
          line: 0,
          code: "step_order",
          message: `trajectory ${trajectoryId} steps MUST be contiguous ascending`,
        });
      }
    }
    if (traj?.step_count !== undefined && traj.step_count !== steps.length) {
      issues.push({
        line: trajectories.get(trajectoryId)?.line ?? 0,
        code: "step_count",
        message: `trajectory ${trajectoryId} step_count ${traj.step_count} != ${steps.length} serialized steps`,
      });
    }
  }
}

function validateEvents(records: AtifRecord[], issues: ValidationIssue[], strict: boolean): void {
  for (let i = 1; i < records.length; i++) {
    const record = records[i]!;
    const line = i + 1;
    if (record.type === "meta") {
      issues.push({
        line,
        code: "meta_repeat",
        message: "strict events writers MUST NOT repeat meta after line 1",
      });
      continue;
    }
    if (record.type !== "event" && record.type !== "extension") {
      issues.push({
        line,
        code: "events_body",
        message: "events documents allow only event and extension body records",
      });
      continue;
    }
    if (record.type === "event") {
      const event = record.event;
      const payloads = [event.session, event.trajectory, event.step, event.action].filter(
        (value) => value !== undefined,
      );
      if (payloads.length > 1 && strict) {
        issues.push({
          line,
          code: "event_payload",
          message: "event SHOULD carry a single payload",
        });
      }
      if (event.session && !record.session_id) {
        issues.push({
          line,
          code: "session_event",
          message: "session events require session_id",
        });
      }
      if (!event.session && !record.trajectory_id) {
        issues.push({
          line,
          code: "trajectory_id",
          message: "non-session events require trajectory_id",
        });
      }
    }
    if (record.type === "extension") {
      validateExtension(record, line, issues);
    }
  }
}

function validateStepShape(
  record: StepRecord,
  line: number,
  issues: ValidationIssue[],
  strict: boolean,
): void {
  for (const part of record.step.content ?? []) {
    validateContentPart(part, line, issues, strict, true);
  }
}

function validateContentPart(
  part: {
    type?: string;
    text?: string;
    reasoning?: unknown;
    data?: unknown;
    source?: unknown;
    action_id?: string;
  },
  line: number,
  issues: ValidationIssue[],
  strict: boolean,
  allowAction: boolean,
): void {
  const payloads = [
    part.text !== undefined ? "text" : undefined,
    part.reasoning !== undefined ? "reasoning" : undefined,
    part.data !== undefined ? "data" : undefined,
    part.source !== undefined ? "source" : undefined,
    part.action_id !== undefined ? "action_id" : undefined,
  ].filter((value): value is string => value !== undefined);
  if (payloads.length !== 1) {
    issues.push({
      line,
      code: "content_part",
      message: "ContentPart MUST populate exactly one payload field",
    });
  }
  if (strict && !part.type) {
    issues.push({
      line,
      code: "content_type",
      message: "ContentPart.type MUST be populated in trajectories documents",
    });
  }
  if (!allowAction && part.action_id !== undefined) {
    issues.push({
      line,
      code: "action_output",
      message: "action content parts MUST NOT appear in Action.output",
    });
  }
}

function validateCanonical(
  canonical: Record<string, unknown> | undefined,
  actionId: string,
  line: number,
  issues: ValidationIssue[],
  strict: boolean,
): void {
  if (!canonical) return;
  const variants = CANONICAL_VARIANT_KEYS.filter((key) => canonical[key] !== undefined);
  if (variants.length > 1) {
    issues.push({
      line,
      code: "canonical_variant",
      message: `action ${actionId} canonical overlay MUST populate at most one semantic variant`,
    });
  }
  if (strict && canonical["type"] === undefined) {
    issues.push({
      line,
      code: "canonical_type",
      message: `action ${actionId} canonical.type MUST be populated in trajectories documents`,
    });
  }
}

function validateMetrics(
  metrics: Record<string, unknown> | undefined,
  line: number,
  issues: ValidationIssue[],
): void {
  if (!metrics) return;
  const input = numberField(metrics, "input_tokens");
  const output = numberField(metrics, "output_tokens");
  const cacheRead = numberField(metrics, "cache_read_tokens") ?? 0;
  const cacheWrite = numberField(metrics, "cache_write_tokens") ?? 0;
  const reasoning = numberField(metrics, "reasoning_tokens") ?? 0;
  if (input !== undefined && input < cacheRead + cacheWrite) {
    issues.push({
      line,
      code: "token_invariant",
      message: "input_tokens MUST be inclusive of cache_read_tokens and cache_write_tokens",
    });
  }
  if (output !== undefined && output < reasoning) {
    issues.push({
      line,
      code: "token_invariant",
      message: "output_tokens MUST be inclusive of reasoning_tokens",
    });
  }
  if ((metrics["cache_read_tokens"] !== undefined || metrics["cache_write_tokens"] !== undefined) && input === undefined) {
    issues.push({
      line,
      code: "token_invariant",
      message: "input_tokens MUST be set when cache token fields are set",
    });
  }
  if (metrics["reasoning_tokens"] !== undefined && output === undefined) {
    issues.push({
      line,
      code: "token_invariant",
      message: "output_tokens MUST be set when reasoning_tokens is set",
    });
  }
}

function validateExtension(record: ExtensionRecord, line: number, issues: ValidationIssue[]): void {
  if (!isExtensionNamespace(record.extension.namespace)) {
    issues.push({
      line,
      code: "extension_namespace",
      message: "extension.namespace MUST be a reverse-DNS domain or RFC 3986 URI",
    });
  }
}

function numberField(obj: Record<string, unknown>, key: string): number | undefined {
  const value = obj[key];
  return typeof value === "number" ? value : undefined;
}

function formatParseError(error: ParseResult.ParseError): string {
  return ParseResult.TreeFormatter.formatErrorSync(error);
}

export function assertValidAtif(text: string): ValidationResult {
  const result = validateAtifJsonl(text, { strict: true });
  return result;
}

export type {
  EventRecord,
  ExtensionRecord,
  MetaRecord,
  SessionRecord,
  StepRecord,
  TrajectoryRecord,
};
