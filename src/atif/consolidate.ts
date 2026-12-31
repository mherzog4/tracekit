import {
  ATIF_DOCUMENT_TYPE_TRAJECTORIES,
  ATIF_SCHEMA_VERSION,
} from "./constants";
import type { AtifRecord, EventRecord, ExtensionRecord } from "./schema";
import { validateAtifJsonl } from "./validator";

type Json = Record<string, unknown>;

interface StreamEvent {
  record: EventRecord;
  line: number;
}

interface FoldedStep {
  step: Json;
  actionIds: string[];
}

interface TrajectoryState {
  trajectoryId: string;
  sessionId?: string;
  patch: Json;
  events: StreamEvent[];
}

export function consolidateEventsJsonl(text: string, createTime?: string): string {
  const validated = validateAtifJsonl(text, { strict: false, allowTornFinalLine: true });
  if (validated.documentType && validated.documentType !== "events") {
    throw new Error("consolidateEventsJsonl expects an events document");
  }
  if (!validated.ok) {
    const first = validated.issues[0];
    throw new Error(
      `invalid ATIF events document${first ? ` at line ${first.line}: ${first.message}` : ""}`,
    );
  }
  return consolidateEventsRecords(validated.records, createTime);
}

export function consolidateEventsRecords(records: AtifRecord[], createTime?: string): string {
  const header = records[0];
  if (!header || header.type !== "meta") {
    throw new Error("events document MUST start with a meta record");
  }

  const extensions: ExtensionRecord[] = [];
  const sessionPatches = new Map<string, Json>();
  const trajectories = new Map<string, TrajectoryState>();
  const seen = new Set<string>();

  for (const record of records.slice(1)) {
    if (record.type === "extension") {
      extensions.push(record);
      continue;
    }
    if (record.type !== "event") continue;
    const event = record.event;
    if (event.session) {
      const sessionId = record.session_id;
      if (!sessionId) continue;
      const key = `${sessionId}:${event.event_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sessionPatches.set(sessionId, mergeObjects(sessionPatches.get(sessionId) ?? {}, event.session as Json));
      continue;
    }
    const trajectoryId = record.trajectory_id;
    if (!trajectoryId) continue;
    const key = `${trajectoryId}:${event.event_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const state = trajectories.get(trajectoryId) ?? {
      trajectoryId,
      sessionId: record.session_id,
      patch: {},
      events: [],
    };
    if (record.session_id) state.sessionId = record.session_id;
    if (event.trajectory) {
      state.patch = mergeTrajectoryPatch(state.patch, event.trajectory as Json);
    } else {
      state.events.push({ record, line: 0 });
    }
    trajectories.set(trajectoryId, state);
  }

  const emitted: unknown[] = [];
  const sessionIds = new Set<string>();
  for (const state of trajectories.values()) {
    if (state.sessionId) sessionIds.add(state.sessionId);
  }
  for (const sessionId of sessionPatches.keys()) sessionIds.add(sessionId);

  const consolidated = [...trajectories.values()].flatMap((state) => consolidateTrajectory(state));

  const sessions = [...sessionIds].map((sessionId) =>
    sessionRecord(sessionId, sessionPatches.get(sessionId) ?? {}, consolidated),
  );

  const manifestSessions = sessions.map((session) => ({
    type: "session",
    session_id: session.session_id,
    session: {
      start_time: session.session.start_time,
      end_time: session.session.end_time,
      final_metrics: session.session.final_metrics,
    },
  }));
  const manifestTrajectories = consolidated.map((item) => ({
    type: "trajectory",
    ...(item.session_id ? { session_id: item.session_id } : {}),
    trajectory_id: item.trajectory_id,
    trajectory: {
      agent: item.trajectory.agent,
      status: item.trajectory.status,
      step_count: item.trajectory.step_count,
      first_step_id: item.trajectory.first_step_id,
      start_time: item.trajectory.start_time,
      end_time: item.trajectory.end_time,
      ...(item.trajectory.parent_trajectory_id
        ? {
            parent_trajectory_id: item.trajectory.parent_trajectory_id,
            parent_reason: item.trajectory.parent_reason,
            parent_step_id: item.trajectory.parent_step_id,
            parent_steps_excluded: item.trajectory.parent_steps_excluded,
          }
        : {}),
    },
  }));

  emitted.push({
    type: "meta",
    meta: {
      schema_version: ATIF_SCHEMA_VERSION,
      document_type: ATIF_DOCUMENT_TYPE_TRAJECTORIES,
      create_time: createTime ?? header.meta.create_time ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      manifest: {
        ...(manifestSessions.length > 0 ? { sessions: manifestSessions } : {}),
        trajectories: manifestTrajectories,
      },
    },
  });

  const bySession = new Map<string | undefined, typeof consolidated>();
  for (const item of consolidated) {
    const key = item.session_id;
    const bucket = bySession.get(key) ?? [];
    bucket.push(item);
    bySession.set(key, bucket);
  }

  for (const session of sessions) {
    emitted.push(session);
    for (const item of bySession.get(session.session_id) ?? []) {
      emitted.push({
        type: "trajectory",
        session_id: item.session_id,
        trajectory_id: item.trajectory_id,
        trajectory: item.trajectory,
      });
      for (const step of item.steps) {
        emitted.push({
          type: "step",
          session_id: item.session_id,
          trajectory_id: item.trajectory_id,
          step,
        });
      }
    }
  }
  for (const item of bySession.get(undefined) ?? []) {
    emitted.push({
      type: "trajectory",
      trajectory_id: item.trajectory_id,
      trajectory: item.trajectory,
    });
    for (const step of item.steps) {
      emitted.push({
        type: "step",
        trajectory_id: item.trajectory_id,
        step,
      });
    }
  }
  for (const extension of extensions) {
    emitted.push(extension);
  }
  return emitted.map((record) => JSON.stringify(record)).join("\n") + "\n";
}

interface ConsolidatedTrajectory {
  session_id?: string;
  trajectory_id: string;
  trajectory: Json;
  steps: Json[];
}

function consolidateTrajectory(state: TrajectoryState): ConsolidatedTrajectory[] {
  const linearized = linearize(state.events);
  const trunk = foldEvents(linearized.trunk, state.patch, false);
  const children = linearized.branches.map((branch, index) => {
    const prefixEvents = eventsThrough(linearized.trunk, branch.afterEventId);
    const prefixFold = foldEvents(prefixEvents, state.patch, false);
    const parentStepId = parentStepFor(prefixFold, branch.afterEventId);
    const folded = foldEvents(branch.events, state.patch, true, prefixFold.steps);
    const parentReason = branch.reason ?? inferBranchReason(branch.events);
    const trajectoryId = uniqueChildId(state.trajectoryId, parentReason, index + 1, linearized.usedIds);
    linearized.usedIds.add(trajectoryId);
    const prefix = parentStepId ?? 0;
    const delta = prefix > 0;
    const branchEventIds = new Set(branch.events.map((item) => item.record.event.event_id));
    for (const step of folded.steps) {
      if (Number(step["step_id"]) <= prefix && !stepTouchesEvents(step, branchEventIds)) {
        step["original_trajectory_id"] = state.trajectoryId;
        step["original_trajectory_reason"] = parentReason;
      }
    }
    const steps = delta
      ? folded.steps.filter(
          (step) => Number(step["step_id"]) > prefix || stepTouchesEvents(step, branchEventIds),
        )
      : folded.steps;
    const childPatch = { ...state.patch };
    delete childPatch["status"];
    delete childPatch["error"];
    delete childPatch["final_metrics"];
    return finalizeTrajectory({
      sessionId: state.sessionId,
      trajectoryId,
      patch: {
        ...childPatch,
        parent_trajectory_id: state.trajectoryId,
        parent_reason: parentReason,
        ...(branch.afterEventId ? { parent_event_id: branch.afterEventId } : {}),
        ...(parentStepId ? { parent_step_id: parentStepId } : {}),
        ...(delta ? { parent_steps_excluded: true } : {}),
        ancestor_trajectory_ids: [state.trajectoryId],
        trajectory_depth: 1,
      },
      steps,
      lastTimestamp: folded.lastTimestamp,
    });
  });

  const trunkFinal = finalizeTrajectory({
    sessionId: state.sessionId,
    trajectoryId: state.trajectoryId,
    patch: {
      ...state.patch,
      ancestor_trajectory_ids: Array.isArray(state.patch["ancestor_trajectory_ids"])
        ? state.patch["ancestor_trajectory_ids"]
        : [],
      child_trajectory_ids: children.map((child) => child.trajectory_id),
      trajectory_depth: typeof state.patch["trajectory_depth"] === "number" ? state.patch["trajectory_depth"] : 0,
    },
    steps: trunk.steps,
    lastTimestamp: trunk.lastTimestamp,
  });
  return [trunkFinal, ...children];
}

function linearize(events: StreamEvent[]): {
  trunk: StreamEvent[];
  branches: Array<{ events: StreamEvent[]; reason?: string; afterEventId?: string }>;
  usedIds: Set<string>;
} {
  const prev = new Map<string, string | null>();
  const aliases = new Map<string, string | null>();
  let head: string | null = null;
  const displaced: Array<{ leaf: string; reason?: string; afterEventId?: string }> = [];
  const byId = new Map<string, StreamEvent>();

  const resolve = (id: string | null | undefined): string | null => {
    if (!id) return null;
    if (aliases.has(id)) return aliases.get(id) ?? null;
    return id;
  };

  for (const item of events) {
    const event = item.record.event;
    byId.set(event.event_id, item);
    if (event.branch && event.action) {
      // ignore branch paired with action
    }
    const isBranch = Boolean(event.branch) && !event.action && !event.session && !event.trajectory;
    if (isBranch) {
      const branch = event.branch as { after_event_id?: string; reason?: string } | undefined;
      const target = resolve(branch?.after_event_id ?? null);
      if (head && head !== target) {
        displaced.push({
          leaf: head,
          reason: branch?.reason,
          afterEventId: target ?? undefined,
        });
      }
      head = target;
      if (!event.step) {
        aliases.set(event.event_id, head);
        continue;
      }
    }
    prev.set(event.event_id, head);
    head = event.event_id;
  }

  const trunkIds = walk(head, prev);
  const trunkSet = new Set(trunkIds);
  const branches: Array<{ events: StreamEvent[]; reason?: string; afterEventId?: string }> = [];
  const visited = new Set(trunkIds);
  for (const tip of displaced) {
    const ids = walk(tip.leaf, prev).filter((id) => !trunkSet.has(id) && !visited.has(id));
    if (ids.length === 0) continue;
    for (const id of ids) visited.add(id);
    const branchEvents = ids.map((id) => byId.get(id)).filter((item): item is StreamEvent => Boolean(item));
    if (branchEvents.every((item) => !item.record.event.step && !item.record.event.action)) continue;
    branches.push({ events: branchEvents, reason: tip.reason, afterEventId: tip.afterEventId });
  }

  return {
    trunk: trunkIds.map((id) => byId.get(id)).filter((item): item is StreamEvent => Boolean(item)),
    branches,
    usedIds: new Set<string>(),
  };
}

function walk(head: string | null, prev: Map<string, string | null>): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  let current = head;
  while (current && !seen.has(current)) {
    seen.add(current);
    ids.push(current);
    current = prev.get(current) ?? null;
  }
  return ids.reverse();
}

function foldEvents(
  events: StreamEvent[],
  patch: Json,
  _branch: boolean,
  parentSteps: Json[] = [],
): { steps: Json[]; lastTimestamp?: string } {
  const steps: Json[] = parentSteps.map((step) => structuredClone(step));
  let current: Json | undefined = steps[steps.length - 1];
  let state: "IDLE" | "GENERATING" | "OBSERVED" = current ? "OBSERVED" : "IDLE";
  const actionsById = new Map<string, Json>();
  const stepsByResponse = new Map<string, Json>();
  for (const step of steps) {
    for (const action of asArray(step["actions"])) {
      if (typeof action["action_id"] === "string") actionsById.set(action["action_id"], action);
    }
  }
  let lastTimestamp: string | undefined = events[events.length - 1]?.record.event.timestamp;

  const close = () => {
    current = undefined;
    state = "IDLE";
  };

  const openAgent = (event: StreamEvent): Json => {
    const step: Json = {
      source: "agent",
      event_ids: [],
      start_time: event.record.event.timestamp,
      end_time: event.record.event.timestamp,
    };
    steps.push(step);
    current = step;
    state = "GENERATING";
    if (event.record.event.response_id) stepsByResponse.set(event.record.event.response_id, step);
    return step;
  };

  for (const item of events) {
    const event = item.record.event;
    lastTimestamp = event.timestamp;
    if (event.action && actionsById.has(event.action.action_id)) {
      const existing = actionsById.get(event.action.action_id)!;
      mergeAction(existing, event.action as unknown as Json, event.event_id, event.timestamp);
      const owner = steps.find((step) =>
        asArray(step["actions"]).some((action) => action["action_id"] === existing["action_id"]),
      );
      if (owner) {
        owner["actions"] = asArray(owner["actions"]).map((action) =>
          action["action_id"] === existing["action_id"] ? existing : action,
        );
      }
      if (owner) {
        owner["end_time"] = maxTime(owner["end_time"], existing["end_time"] ?? event.timestamp);
        if (owner === current) state = "OBSERVED";
      }
      continue;
    }

    if (event.step && (event.step.source === "user" || event.step.source === "system")) {
      close();
      const step = materializeStep(item);
      steps.push(step);
      indexActions(step, actionsById);
      current = step;
      state = "IDLE";
      continue;
    }

    if (event.response_id && stepsByResponse.has(event.response_id) && (event.step || event.action)) {
      const target = stepsByResponse.get(event.response_id)!;
      mergeEventIntoStep(target, item, actionsById);
      current = target;
      continue;
    }

    if (
      event.step?.source === "agent" &&
      !event.step.content &&
      !event.step.actions &&
      (event.step.metrics || event.step.stop_reason) &&
      !event.response_id
    ) {
      const target = current?.["source"] === "agent" ? current : [...steps].reverse().find((step) => step["source"] === "agent");
      if (target) {
        mergeEventIntoStep(target, item, actionsById);
      } else {
        const step = openAgent(item);
        mergeEventIntoStep(step, item, actionsById);
      }
      continue;
    }

    const incomingAgent = event.step?.source === "agent" || Boolean(event.action);
    if (!incomingAgent) continue;

    const canCoalesce =
      Boolean(current) &&
      current?.["source"] === "agent" &&
      current["stop_reason"] === undefined &&
      ((event.response_id && currentResponseId(current, stepsByResponse) === event.response_id) ||
        !event.response_id);

    if (canCoalesce && current) {
      mergeEventIntoStep(current, item, actionsById);
      continue;
    }

    const step = openAgent(item);
    mergeEventIntoStep(step, item, actionsById);
  }

  let nextId = 1;
  for (const step of steps) {
    step["step_id"] = nextId;
    nextId += 1;
    fillStepTypes(step);
  }

  return { steps, lastTimestamp };
}

function materializeStep(event: StreamEvent): Json {
  const step = structuredClone((event.record.event.step ?? { source: "user" }) as unknown as Json);
  step["event_ids"] = [event.record.event.event_id];
  step["start_time"] = step["start_time"] ?? event.record.event.timestamp;
  step["end_time"] = step["end_time"] ?? event.record.event.timestamp;
  return step;
}

function mergeEventIntoStep(step: Json, item: StreamEvent, actionsById: Map<string, Json>): void {
  const event = item.record.event;
  const ids = Array.isArray(step["event_ids"]) ? [...(step["event_ids"] as string[])] : [];
  if (!ids.includes(event.event_id)) ids.push(event.event_id);
  step["event_ids"] = ids;
  step["end_time"] = maxTime(step["end_time"], event.timestamp);
  if (event.step) {
    const incoming = event.step as unknown as Json;
    if (incoming["content"]) {
      step["content"] = foldContent(asArray(step["content"]), asArray(incoming["content"]));
    }
    if (incoming["actions"]) {
      step["actions"] = upsertActions(
        asArray(step["actions"]),
        asArray(incoming["actions"]),
        event.event_id,
        event.timestamp,
        actionsById,
      );
    }
    if (incoming["metrics"]) {
      step["metrics"] = mergeMetrics(step["metrics"], incoming["metrics"] as Json, event.response_id);
    }
    if (incoming["stop_reason"]) step["stop_reason"] = incoming["stop_reason"];
    if (incoming["compaction"]) step["compaction"] = incoming["compaction"];
    if (incoming["model"]) step["model"] = incoming["model"];
    if (incoming["citations"]) {
      step["citations"] = [...asArray(step["citations"]), ...asArray(incoming["citations"])];
    }
    for (const key of [
      "error",
      "extensions",
      "modified_fields",
      "agent_name",
      "original_trajectory_id",
      "original_trajectory_reason",
    ]) {
      if (incoming[key] !== undefined) step[key] = incoming[key];
    }
    if (typeof incoming["start_time"] === "string") {
      step["start_time"] =
        typeof step["start_time"] === "string" && Date.parse(String(step["start_time"])) <= Date.parse(incoming["start_time"])
          ? step["start_time"]
          : incoming["start_time"];
    }
    if (typeof incoming["end_time"] === "string") {
      step["end_time"] = maxTime(step["end_time"], incoming["end_time"]);
    }
  }
  if (event.action) {
    const actionId = event.action.action_id;
    const existing = actionsById.get(actionId);
    if (existing) {
      mergeAction(existing, event.action as unknown as Json, event.event_id, event.timestamp);
    } else {
      const created = structuredClone(event.action as unknown as Json);
      created["event_ids"] = [event.event_id];
      actionsById.set(actionId, created);
      const actions = asArray(step["actions"]);
      actions.push(created);
      step["actions"] = actions;
    }
    const content = asArray(step["content"]);
    if (!content.some((part) => part["action_id"] === actionId)) {
      content.push({ type: "action", action_id: actionId });
      step["content"] = content;
    }
  }
}

function mergeAction(target: Json, incoming: Json, eventId: string, timestamp: string): void {
  const ids = Array.isArray(target["event_ids"]) ? [...(target["event_ids"] as string[])] : [];
  if (!ids.includes(eventId)) ids.push(eventId);
  target["event_ids"] = ids;
  if (incoming["output"]) {
    target["output"] = foldContent(asArray(target["output"]), asArray(incoming["output"]));
  }
  if (incoming["canonical"]) {
    target["canonical"] = mergeCanonical(target["canonical"], incoming["canonical"]);
  }
  for (const key of [
    "approval",
    "error",
    "extensions",
    "modified_fields",
    "arguments",
    "name",
    "type",
    "metrics",
    "model",
    "executor",
    "environment_name",
    "parent_action_id",
    "task_id",
    "task_detached",
    "uri",
    "start_time",
  ]) {
    if (incoming[key] !== undefined) target[key] = incoming[key];
  }
  if (incoming["error"] || incoming["errored"] === true) target["errored"] = true;
  if (incoming["end_time"] || incoming["output"]) {
    target["end_time"] = maxTime(target["end_time"], incoming["end_time"] ?? timestamp);
  }
}

function mergeCanonical(prior: unknown, incoming: unknown): unknown {
  if (!incoming || typeof incoming !== "object") return prior ?? incoming;
  if (!prior || typeof prior !== "object") return incoming;
  const left = prior as Json;
  const right = incoming as Json;
  const merged: Json = { ...left };
  for (const [key, value] of Object.entries(right)) {
    if (value === undefined || value === null) continue;
    if (key === "type") {
      merged[key] = value;
      continue;
    }
    if (merged[key] && typeof merged[key] === "object" && typeof value === "object" && !Array.isArray(value)) {
      merged[key] = { ...(merged[key] as Json), ...(value as Json) };
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function foldContent(prev: Json[], next: Json[]): Json[] {
  const out = prev.map((part) => ({ ...part }));
  for (const part of next) {
    const incoming = { ...part };
    const last = out[out.length - 1];
    if (last && canFold(last, incoming)) {
      if (typeof last["text"] === "string" && typeof incoming["text"] === "string") {
        last["text"] = `${last["text"]}${incoming["text"]}`;
        continue;
      }
      const left = asObject(last["reasoning"]);
      const right = asObject(incoming["reasoning"]);
      if (left && right && typeof left["text"] === "string" && typeof right["text"] === "string") {
        last["reasoning"] = { ...left, text: `${left["text"]}${right["text"]}` };
        continue;
      }
    }
    out.push(incoming);
  }
  return out;
}

function canFold(prev: Json, next: Json): boolean {
  if (hasMeta(prev) || hasMeta(next)) return false;
  if (typeof prev["text"] === "string" && typeof next["text"] === "string") return true;
  const left = asObject(prev["reasoning"]);
  const right = asObject(next["reasoning"]);
  if (!left || !right) return false;
  if (left["signature"] || right["signature"]) return false;
  if (typeof left["text"] !== "string" || typeof right["text"] !== "string") return false;
  return Boolean(left["summarized"]) === Boolean(right["summarized"]);
}

function hasMeta(part: Json): boolean {
  return Boolean(part["modified_fields"] || part["extensions"]);
}

function fillStepTypes(step: Json): void {
  if (Array.isArray(step["content"])) {
    step["content"] = asArray(step["content"]).map(fillContentType);
  }
  if (Array.isArray(step["actions"])) {
    step["actions"] = asArray(step["actions"]).map((action) => {
      const next = { ...action };
      if (Array.isArray(next["output"])) next["output"] = asArray(next["output"]).map(fillContentType);
      if (next["canonical"]) next["canonical"] = fillCanonicalType(next["canonical"]);
      if (!next["type"]) next["type"] = "tool";
      return next;
    });
  }
}

function fillContentType(part: Json): Json {
  if (part["type"]) return part;
  if (part["text"] !== undefined) return { ...part, type: "text" };
  if (part["reasoning"] !== undefined) return { ...part, type: "reasoning" };
  if (part["data"] !== undefined) return { ...part, type: "data" };
  if (part["action_id"] !== undefined) return { ...part, type: "action" };
  const source = asObject(part["source"]);
  const media = typeof source?.["media_type"] === "string" ? source["media_type"] : "";
  if (media.startsWith("image/")) return { ...part, type: "image" };
  if (media.startsWith("audio/")) return { ...part, type: "audio" };
  if (media.startsWith("video/")) return { ...part, type: "video" };
  if (source) return { ...part, type: "document" };
  return part;
}

function fillCanonicalType(canonical: unknown): unknown {
  if (!canonical || typeof canonical !== "object") return canonical;
  const obj = { ...(canonical as Json) };
  const multi = asObject(obj["multi"]);
  if (multi && Array.isArray(multi["actions"])) {
    obj["multi"] = {
      ...multi,
      actions: multi["actions"].map((action) => fillCanonicalType(action)),
    };
  }
  if (typeof obj["type"] === "string") return obj;
  const variants = [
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
  ];
  const found = variants.find((key) => obj[key] !== undefined);
  obj["type"] = found ?? (obj["mcp"] ? "mcp_tool" : "extension");
  return obj;
}

function finalizeTrajectory(args: {
  sessionId?: string;
  trajectoryId: string;
  patch: Json;
  steps: Json[];
  lastTimestamp?: string;
}): ConsolidatedTrajectory {
  const steps = args.steps;
  const start = steps.map((step) => step["start_time"]).find((value) => typeof value === "string") as string | undefined;
  const end =
    [...steps]
      .reverse()
      .map((step) => step["end_time"] ?? step["start_time"])
      .find((value) => typeof value === "string") as string | undefined;
  const last = steps[steps.length - 1];
  const status =
    typeof args.patch["status"] === "string"
      ? args.patch["status"]
      : deriveStatus(last);
  const agent = asObject(args.patch["agent"]) ?? { name: "unknown" };
  if (!agent["name"]) agent["name"] = "unknown";
  const trajectory: Json = {
    ...stripPatch(args.patch),
    agent,
    status,
    start_time: start ?? args.patch["start_time"],
    end_time: end ?? (steps.length === 0 ? args.lastTimestamp : undefined),
    step_count: steps.length,
    ...(steps.length > 0 ? { first_step_id: steps[0]?.["step_id"] ?? 1 } : {}),
    final_metrics: rollupSteps(steps, start, typeof end === "string" ? end : undefined),
  };
  return {
    session_id: args.sessionId,
    trajectory_id: args.trajectoryId,
    trajectory,
    steps,
  };
}

function sessionRecord(sessionId: string, patch: Json, trajectories: ConsolidatedTrajectory[]) {
  const matched = trajectories.filter((item) => item.session_id === sessionId);
  const starts = matched
    .map((item) => item.trajectory["start_time"])
    .filter((value): value is string => typeof value === "string")
    .sort();
  const ends = matched
    .map((item) => item.trajectory["end_time"])
    .filter((value): value is string => typeof value === "string")
    .sort();
  const nativeSteps = matched.flatMap((item) =>
    item.steps.filter((step) => step["original_trajectory_id"] == null),
  );
  return {
    type: "session" as const,
    session_id: sessionId,
    session: {
      ...patch,
      start_time: starts[0],
      end_time: ends[ends.length - 1],
      final_metrics: rollupSteps(nativeSteps, starts[0], ends[ends.length - 1]),
    },
  };
}

function rollupSteps(steps: Json[], start?: string, end?: string): Json {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let reasoning = 0;
  let cost = 0;
  let hasCost = true;
  let llm = 0;
  let sawCostField = false;
  for (const step of steps) {
    const metrics = asObject(step["metrics"]);
    const isLlm = step["source"] === "agent" && (metrics || step["stop_reason"] || asArray(step["content"]).some((part) => part["action_id"] === undefined));
    if (isLlm) llm += 1;
    if (!metrics) {
      if (isLlm) hasCost = false;
      continue;
    }
    input += num(metrics["input_tokens"]);
    output += num(metrics["output_tokens"]);
    cacheRead += num(metrics["cache_read_tokens"]);
    cacheWrite += num(metrics["cache_write_tokens"]);
    reasoning += num(metrics["reasoning_tokens"]);
    if (typeof metrics["cost_usd"] === "number") {
      cost += metrics["cost_usd"];
      sawCostField = true;
    } else if (isLlm) {
      hasCost = false;
    }
  }
  const duration =
    start && end ? Math.max(0, Date.parse(end) - Date.parse(start)) : undefined;
  return {
    total_input_tokens: input,
    total_output_tokens: output,
    total_cache_read_tokens: cacheRead,
    total_cache_write_tokens: cacheWrite,
    total_reasoning_tokens: reasoning,
    total_steps: steps.length,
    total_llm_calls: llm,
    ...(duration !== undefined ? { total_duration_ms: duration } : {}),
    ...(hasCost && sawCostField ? { total_cost_usd: cost, cost_source: "reported" } : {}),
  };
}

function deriveStatus(step: Json | undefined): string {
  const reason = step?.["stop_reason"];
  if (reason === "completed") return "completed";
  if (reason === "cancelled") return "cancelled";
  if (reason === "context_limit") return "context_limit";
  if (reason === "max_tokens" || reason === "errored" || reason === "timed_out" || reason === "refused") return "failed";
  return "running";
}

function inferBranchReason(events: StreamEvent[]): string {
  const steps = events.filter((item) => item.record.event.step);
  if (steps.length === 1 && steps[0]?.record.event.step?.source === "agent") return "retry";
  return "rewind";
}

function parentStepFor(trunk: { steps: Json[] }, afterEventId?: string): number | undefined {
  if (!afterEventId) return undefined;
  for (const step of trunk.steps) {
    const ids = Array.isArray(step["event_ids"]) ? (step["event_ids"] as string[]) : [];
    if (ids.includes(afterEventId)) return Number(step["step_id"]);
    for (const action of asArray(step["actions"])) {
      const actionIds = Array.isArray(action["event_ids"]) ? (action["event_ids"] as string[]) : [];
      if (actionIds.includes(afterEventId)) return Number(step["step_id"]);
    }
  }
  return undefined;
}

function uniqueChildId(parent: string, reason: string, index: number, used: Set<string>): string {
  let id = `${parent}#${reason}-${index}`;
  let n = index;
  while (used.has(id)) {
    n += 1;
    id = `${parent}#${reason}-${n}`;
  }
  return id;
}

function mergeTrajectoryPatch(prior: Json, incoming: Json): Json {
  const merged = { ...prior };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || value === null) continue;
    if (key === "agent" || key === "extensions" || key === "modified_fields") {
      merged[key] = mergeObjects(asObject(merged[key]) ?? {}, value as Json);
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function mergeObjects(prior: Json, incoming: Json): Json {
  const merged = { ...prior };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || value === null) continue;
    if (merged[key] && typeof merged[key] === "object" && typeof value === "object" && !Array.isArray(value)) {
      merged[key] = { ...(merged[key] as Json), ...(value as Json) };
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function mergeMetrics(prior: unknown, incoming: Json, responseId?: string): Json {
  const merged = { ...(asObject(prior) ?? {}), ...incoming };
  if (responseId && merged["response_id"] === undefined) merged["response_id"] = responseId;
  return merged;
}

function stripPatch(patch: Json): Json {
  const out = { ...patch };
  delete out["start_time"];
  delete out["end_time"];
  return out;
}

function indexActions(step: Json, actionsById: Map<string, Json>): void {
  for (const action of asArray(step["actions"])) {
    if (typeof action["action_id"] === "string") actionsById.set(action["action_id"], action);
  }
}

function upsertActions(
  existing: Json[],
  incoming: Json[],
  eventId: string,
  timestamp: string,
  actionsById: Map<string, Json>,
): Json[] {
  const out = existing.map((action) => action);
  for (const action of incoming) {
    const id = typeof action["action_id"] === "string" ? action["action_id"] : undefined;
    if (!id) continue;
    const found = actionsById.get(id);
    if (found) {
      mergeAction(found, action, eventId, timestamp);
    } else {
      const created = { ...action, event_ids: [eventId] };
      out.push(created);
      actionsById.set(id, created);
    }
  }
  return out;
}

function eventsThrough(events: StreamEvent[], afterEventId?: string): StreamEvent[] {
  if (!afterEventId) return [];
  const index = events.findIndex((item) => item.record.event.event_id === afterEventId);
  return index >= 0 ? events.slice(0, index + 1) : [];
}

function stepTouchesEvents(step: Json, eventIds: Set<string>): boolean {
  const ids = Array.isArray(step["event_ids"]) ? (step["event_ids"] as string[]) : [];
  if (ids.some((id) => eventIds.has(id))) return true;
  for (const action of asArray(step["actions"])) {
    const actionIds = Array.isArray(action["event_ids"]) ? (action["event_ids"] as string[]) : [];
    if (actionIds.some((id) => eventIds.has(id))) return true;
  }
  return false;
}

function currentResponseId(step: Json, stepsByResponse: Map<string, Json>): string | undefined {
  for (const [id, value] of stepsByResponse) {
    if (value === step) return id;
  }
  return undefined;
}

function maxTime(a: unknown, b: unknown): unknown {
  if (typeof a !== "string") return b;
  if (typeof b !== "string") return a;
  return Date.parse(b) >= Date.parse(a) ? b : a;
}

function asArray(value: unknown): Json[] {
  return Array.isArray(value) ? (value as Json[]) : [];
}

function asObject(value: unknown): Json | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined;
}

function num(value: unknown): number {
  return typeof value === "number" ? value : 0;
}
