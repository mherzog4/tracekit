import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";
import type { NormalizedSession } from "../model/types";
import type { AtlasConsent, AtlasCorpusKind, ExclusionDecision, ExclusionReview, ExclusionRule } from "./types";
import { ATLAS_SCHEMA_VERSION } from "./types";

export function parseExclusionList(text: string): ExclusionRule[] {
  const rules: ExclusionRule[] = [];
  const seen = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const rule = toRule(line);
    const key = `${rule.kind}:${rule.normalized}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rules.push(rule);
  }
  return rules;
}

export async function loadExclusionRules(options: {
  exclusions?: string[];
  exclusionFile?: string;
}): Promise<ExclusionRule[]> {
  const chunks: string[] = [];
  if (options.exclusionFile) {
    chunks.push(await readFile(options.exclusionFile, "utf8"));
  }
  if (options.exclusions && options.exclusions.length > 0) {
    chunks.push(options.exclusions.join("\n"));
  }
  return parseExclusionList(chunks.join("\n"));
}

export function reviewExclusions(
  sessions: NormalizedSession[],
  rules: ExclusionRule[],
  options: { consent: AtlasConsent; corpusKind: AtlasCorpusKind; accepted: boolean },
): ExclusionReview {
  const included: ExclusionDecision[] = [];
  const excluded: ExclusionDecision[] = [];
  const ordered = [...sessions].sort((a, b) => a.sessionId.localeCompare(b.sessionId) || a.sourcePath.localeCompare(b.sourcePath));
  for (const session of ordered) {
    const decision = decide(session, rules);
    if (decision.included) included.push(decision);
    else excluded.push(decision);
  }
  return {
    schema_version: ATLAS_SCHEMA_VERSION,
    consent: options.consent,
    corpus_kind: options.corpusKind,
    rules,
    included_count: included.length,
    excluded_count: excluded.length,
    included,
    excluded,
    review_required: true,
    accepted: options.accepted,
  };
}

export function applyExclusions(sessions: NormalizedSession[], review: ExclusionReview): NormalizedSession[] {
  const excluded = new Set(review.excluded.map((item) => `${item.session_id}\0${item.source_path}`));
  return sessions
    .filter((session) => !excluded.has(`${session.sessionId}\0${session.sourcePath}`))
    .sort((a, b) => a.sessionId.localeCompare(b.sessionId) || a.sourcePath.localeCompare(b.sourcePath));
}

function decide(session: NormalizedSession, rules: ExclusionRule[]): ExclusionDecision {
  const cwd = session.cwd ?? session.trajectories.find((trajectory) => trajectory.cwd)?.cwd;
  const haystacks = [session.sourcePath, cwd, ...session.trajectories.map((trajectory) => trajectory.cwd)].filter(
    (value): value is string => Boolean(value),
  );
  for (const rule of rules) {
    for (const haystack of haystacks) {
      if (matches(rule, haystack)) {
        return {
          session_id: session.sessionId,
          harness: session.harness,
          cwd: cwd ?? null,
          source_path: session.sourcePath,
          included: false,
          reason: rule.kind === "path" ? "matched excluded directory" : "matched excluded project",
          matched_rule: rule.raw,
        };
      }
    }
  }
  return {
    session_id: session.sessionId,
    harness: session.harness,
    cwd: cwd ?? null,
    source_path: session.sourcePath,
    included: true,
    reason: "included",
    matched_rule: null,
  };
}

function matches(rule: ExclusionRule, value: string): boolean {
  const normalizedValue = normalizePath(value);
  if (rule.kind === "path") {
    return (
      normalizedValue === rule.normalized ||
      normalizedValue.startsWith(`${rule.normalized}/`) ||
      normalizedValue.startsWith(`${rule.normalized}${sep}`)
    );
  }
  const segments = normalizedValue.split(/[\\/]/).filter(Boolean);
  return segments.some((segment) => segment.toLowerCase() === rule.normalized);
}

function toRule(raw: string): ExclusionRule {
  const looksLikePath = raw.includes("/") || raw.includes("\\") || raw.startsWith("~") || raw.startsWith(".") || isAbsolute(raw);
  if (looksLikePath) {
    return { raw, kind: "path", normalized: normalizePath(raw) };
  }
  return { raw, kind: "project", normalized: raw.toLowerCase() };
}

function normalizePath(value: string): string {
  const expanded = value.startsWith("~/") ? `${homedir()}${value.slice(1)}` : value === "~" ? homedir() : value;
  const resolved = isAbsolute(expanded) ? resolve(expanded) : expanded.replace(/\\/g, "/");
  return resolved.replace(/\\/g, "/").replace(/\/+$/, "");
}
