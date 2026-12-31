import { createHash } from "node:crypto";
import { anonymizeHomePaths } from "./paths";

export interface RedactionHit {
  code: string;
  count: number;
}

export interface RedactionResult {
  text: string;
  hits: RedactionHit[];
}

export interface RedactionFinding {
  rule: string;
  line: number;
  path: string;
}

export interface RedactionSummary {
  total: number;
  hits: RedactionHit[];
}

interface TextRule {
  code: string;
  reason: "pii" | "secret" | "policy";
  find: (text: string) => Array<{ start: number; end: number; replacement: string }>;
}

const EMAIL_ALLOWLIST_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "example.edu",
  "localhost",
  "invalid",
  "test",
]);
const EMAIL_ALLOWLIST_LOCAL = new Set([
  "user",
  "username",
  "name",
  "email",
  "noreply",
  "no-reply",
  "donotreply",
  "do-not-reply",
  "placeholder",
]);
const SENSITIVE_KEY =
  /(?:^|[_-])(?:password|passwd|passphrase|secret|token|api[_-]?key|apikey|private[_-]?key|access[_-]?key|secret[_-]?key|client[_-]?secret|refresh[_-]?token|auth(?:orization)?|cookie|set[_-]?cookie|credentials?|session[_-]?token|aws[_-]?secret(?:[_-]?access)?[_-]?key)(?:$|[_-])/i;
const TOKEN_COUNT_KEY = /(?:^|_)(?:input_|output_|cache_read_|cache_write_|cache_creation_|reasoning_|total_)?tokens?(?:_|$)/i;
const IDENTIFIER_KEYS = new Set([
  "session_id",
  "sessionId",
  "trajectory_id",
  "trajectoryId",
  "parent_trajectory_id",
  "parentTrajectoryId",
  "parent_event_id",
  "parent_action_id",
  "original_trajectory_id",
  "originalTrajectoryId",
  "action_id",
  "actionId",
  "event_id",
  "eventId",
  "childTrajectoryId",
  "child_trajectory_id",
  "response_id",
  "id",
]);
const IDENTIFIER_ARRAY_KEYS = new Set([
  "ancestor_trajectory_ids",
  "child_trajectory_ids",
  "event_ids",
  "action_ids",
  "sessionIds",
  "trajectoryIds",
  "session_ids",
  "trajectory_ids",
]);
const PATH_KEYS = new Set([
  "path",
  "file",
  "filename",
  "file_path",
  "filepath",
  "cwd",
  "source_path",
  "sourcePath",
  "workdir",
  "uri",
]);
const ENV_CONTENT_KEYS = new Set([
  "content",
  "contents",
  "text",
  "data",
  "body",
  "value",
  "stdout",
  "output",
  "outputText",
  "before",
  "after",
  "unified",
]);

const TEXT_RULES: TextRule[] = [
  { code: "private_key", reason: "secret", find: findPrivateKeys },
  { code: "url_credentials", reason: "secret", find: findUrlCredentials },
  { code: "basic_auth", reason: "secret", find: findBasicAuth },
  { code: "cookie", reason: "secret", find: findCookies },
  { code: "bearer", reason: "secret", find: findBearer },
  { code: "jwt", reason: "secret", find: (text) => findRegex(text, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_JWT]") },
  { code: "aws_access_key", reason: "secret", find: (text) => findRegex(text, /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]") },
  { code: "github_token", reason: "secret", find: (text) => findRegex(text, /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, "[REDACTED_GITHUB_TOKEN]") },
  { code: "github_pat", reason: "secret", find: (text) => findRegex(text, /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED_GITHUB_TOKEN]") },
  { code: "google_api_key", reason: "secret", find: (text) => findRegex(text, /\bAIza[0-9A-Za-z_-]{35}\b/g, "[REDACTED_GOOGLE_KEY]") },
  { code: "huggingface_token", reason: "secret", find: (text) => findRegex(text, /\bhf_[A-Za-z0-9]{20,}\b/g, "[REDACTED_HF_TOKEN]") },
  { code: "npm_token", reason: "secret", find: (text) => findRegex(text, /\bnpm_[A-Za-z0-9]{20,}\b/g, "[REDACTED_NPM_TOKEN]") },
  { code: "stripe_key", reason: "secret", find: (text) => findRegex(text, /\b(?:(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,})\b/g, "[REDACTED_STRIPE_KEY]") },
  { code: "openai_key", reason: "secret", find: (text) => findRegex(text, /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_API_KEY]") },
  { code: "slack_token", reason: "secret", find: (text) => findRegex(text, /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED_SLACK_TOKEN]") },
  { code: "env_secret", reason: "secret", find: findAssignmentSecrets },
  { code: "env_file", reason: "secret", find: (text) => findEnvFileValues(text) },
  { code: "email", reason: "pii", find: findEmails },
  { code: "phone", reason: "pii", find: findPhones },
  { code: "ssn", reason: "pii", find: findSsns },
  { code: "credit_card", reason: "pii", find: findCreditCards },
  { code: "home_path", reason: "pii", find: findHomePaths },
];

export function redactText(input: string): RedactionResult {
  const hits: RedactionHit[] = [];
  const text = applyTextRules(input, hits);
  return { text, hits };
}

export function scanText(input: string, path = "$", line = 1): RedactionFinding[] {
  const findings: RedactionFinding[] = [];
  for (const rule of TEXT_RULES) {
    const matches = rule.find(input);
    for (let i = 0; i < matches.length; i++) {
      findings.push({ rule: rule.code, line, path });
    }
  }
  return findings;
}

export function redactJsonl(input: string): RedactionResult {
  const hits: RedactionHit[] = [];
  const parsed = parseJsonl(input);
  const identifierMap = buildIdentifierMap(parsed.records);
  const atif = isAtifDocument(parsed.records);
  const out: string[] = [];

  for (const row of parsed.rows) {
    if (row.kind === "blank") {
      out.push(row.raw);
      continue;
    }
    if (row.kind === "text") {
      const result = redactText(row.raw);
      mergeHits(hits, result.hits);
      out.push(result.text);
      continue;
    }
    const remapped = remapIdentifiers(row.value, identifierMap, hits);
    const redacted = redactUnknown(remapped, hits, { envContext: false });
    const annotated = atif ? annotateAtifRecord(row.value, redacted) : redacted;
    out.push(JSON.stringify(annotated));
  }

  return { text: finalizeJsonl(out, input), hits };
}

export function scanJsonl(input: string): RedactionFinding[] {
  const findings: RedactionFinding[] = [];
  const parsed = parseJsonl(input);
  for (const row of parsed.rows) {
    if (row.kind === "blank") continue;
    if (row.kind === "text") {
      findings.push(...scanText(row.raw, "$", row.line));
      continue;
    }
    scanUnknown(row.value, "$", row.line, findings, { envContext: false });
  }
  return findings;
}

export function redactValue<T>(value: T): T {
  const hits: RedactionHit[] = [];
  const remapped = remapIdentifiers(value, buildIdentifierMapFromValue(value), hits);
  return redactUnknown(remapped, hits, { envContext: false }) as T;
}

export function scanValue(value: unknown, path = "$", line = 1): RedactionFinding[] {
  const findings: RedactionFinding[] = [];
  scanUnknown(value, path, line, findings, { envContext: false });
  return findings;
}

export function summarizeHits(hits: RedactionHit[]): RedactionSummary {
  return {
    total: hits.reduce((sum, hit) => sum + hit.count, 0),
    hits: hits.map((hit) => ({ ...hit })),
  };
}

export function isSensitiveKey(key: string): boolean {
  if (TOKEN_COUNT_KEY.test(key) && !/secret|password|api/i.test(key)) return false;
  if (/^session_?id$/i.test(key)) return false;
  return SENSITIVE_KEY.test(key);
}

function applyTextRules(input: string, hits: RedactionHit[]): string {
  let text = input;
  for (const rule of TEXT_RULES) {
    const matches = rule.find(text);
    if (matches.length === 0) continue;
    hits.push({ code: rule.code, count: matches.length });
    text = applyReplacements(text, matches);
  }
  return text;
}

function applyReplacements(
  text: string,
  matches: Array<{ start: number; end: number; replacement: string }>,
): string {
  const ordered = [...matches].sort((a, b) => b.start - a.start);
  let out = text;
  for (const match of ordered) {
    out = out.slice(0, match.start) + match.replacement + out.slice(match.end);
  }
  return out;
}

function findRegex(
  text: string,
  pattern: RegExp,
  replacement: string,
): Array<{ start: number; end: number; replacement: string }> {
  const matches: Array<{ start: number; end: number; replacement: string }> = [];
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    matches.push({ start: match.index, end: match.index + match[0].length, replacement });
  }
  return matches;
}

function findPrivateKeys(text: string): Array<{ start: number; end: number; replacement: string }> {
  const matches: Array<{ start: number; end: number; replacement: string }> = [];
  const begin = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g;
  let match: RegExpExecArray | null;
  while ((match = begin.exec(text)) !== null) {
    const start = match.index;
    const afterBegin = start + match[0].length;
    const endMarker = text.indexOf("-----END ", afterBegin);
    let end: number | undefined;
    if (endMarker !== -1 && isPemSpan(text.slice(afterBegin, endMarker))) {
      const close = text.indexOf("-----", endMarker + 9);
      end = close === -1 ? text.length : close + 5;
    } else {
      end = truncatedPrivateKeyEnd(text, afterBegin);
    }
    if (end === undefined) {
      begin.lastIndex = afterBegin;
      continue;
    }
    matches.push({ start, end, replacement: "[REDACTED_PRIVATE_KEY]" });
    begin.lastIndex = end;
  }
  return matches;
}

function findUrlCredentials(text: string): Array<{ start: number; end: number; replacement: string }> {
  return findRegexReplace(
    text,
    /\b([a-z][a-z0-9+.-]*:\/\/)([^\/\s:@]*):([^\/\s@]+)@/gi,
    (match) => `${match[1]}${match[2]}:[REDACTED_CREDENTIAL]@`,
  ).filter((match) => !isPlaceholderValue(extractUrlPassword(text.slice(match.start, match.end))));
}

function findBasicAuth(text: string): Array<{ start: number; end: number; replacement: string }> {
  return findRegexReplace(text, /\bBasic\s+[A-Za-z0-9+\/=]{8,}/g, () => "Basic [REDACTED_TOKEN]");
}

function findCookies(text: string): Array<{ start: number; end: number; replacement: string }> {
  return findRegexReplace(text, /\b((?:Set-)?Cookie)\s*:\s*[^\n]+/gi, (match) => `${match[1]}: [REDACTED_COOKIE]`).filter(
    (match) => !isPlaceholderValue(text.slice(match.start, match.end).replace(/^(?:Set-)?Cookie\s*:\s*/i, "")),
  );
}

function findBearer(text: string): Array<{ start: number; end: number; replacement: string }> {
  return findRegexReplace(text, /\bBearer\s+[A-Za-z0-9._\-+=\/]{12,}/g, () => "Bearer [REDACTED_TOKEN]");
}

function findAssignmentSecrets(text: string): Array<{ start: number; end: number; replacement: string }> {
  return findRegexReplace(
    text,
    /\b([A-Z0-9_]*(?:API[_-]?KEY|SECRET|TOKEN(?!S)|PASSWORD|PASSWD|PRIVATE[_-]?KEY)[A-Z0-9_]*)\s*[=:]\s*(?:"([^"]*)"|'([^']*)'|([^\s"'\\]+))/gi,
    (match) => `${match[1]}=[REDACTED_SECRET]`,
  ).filter((match) => {
    const value = matchValueFromAssignment(text.slice(match.start, match.end));
    return !isPlaceholderValue(value);
  });
}

function findEnvFileValues(
  text: string,
  options: { force?: boolean } = {},
): Array<{ start: number; end: number; replacement: string }> {
  if (!options.force && !looksLikeEnvFile(text)) return [];
  const matches: Array<{ start: number; end: number; replacement: string }> = [];
  const lineRe = /^([+\- ]?[ \t]*(?:export[ \t]+)?)([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*/gm;
  let match: RegExpExecArray | null;
  while ((match = lineRe.exec(text)) !== null) {
    const valueStart = match.index + match[0].length;
    const parsed = readEnvValue(text, valueStart);
    const value = stripEnvComment(parsed.raw).trim();
    if (value && !isRedactedPlaceholder(unquote(value))) {
      matches.push({
        start: valueStart,
        end: parsed.end,
        replacement: "[REDACTED_ENV]",
      });
    }
    lineRe.lastIndex = parsed.end;
  }
  return matches;
}

function findEmails(text: string): Array<{ start: number; end: number; replacement: string }> {
  const matches: Array<{ start: number; end: number; replacement: string }> = [];
  const re = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (isAllowedEmail(match[0])) continue;
    matches.push({ start: match.index, end: match.index + match[0].length, replacement: "[REDACTED_EMAIL]" });
  }
  return matches;
}

function findPhones(text: string): Array<{ start: number; end: number; replacement: string }> {
  const matches: Array<{ start: number; end: number; replacement: string }> = [];
  const re = /(?<!\d)(?:\+?1[-.\s])?(?:\(?\d{3}\)?[-.\s])\d{3}[-.\s]\d{4}(?!\d)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    matches.push({ start: match.index, end: match.index + match[0].length, replacement: "[REDACTED_PHONE]" });
  }
  return matches;
}

function findSsns(text: string): Array<{ start: number; end: number; replacement: string }> {
  const matches: Array<{ start: number; end: number; replacement: string }> = [];
  const re = /\b(?!000|666|9\d{2})\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    matches.push({ start: match.index, end: match.index + match[0].length, replacement: "[REDACTED_SSN]" });
  }
  return matches;
}

function findCreditCards(text: string): Array<{ start: number; end: number; replacement: string }> {
  const matches: Array<{ start: number; end: number; replacement: string }> = [];
  const re = /\b\d(?:[ -]?\d){12,18}\b/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const digits = match[0].replace(/\D/g, "");
    if (digits.length < 13 || digits.length > 19 || !luhnValid(digits)) continue;
    matches.push({ start: match.index, end: match.index + match[0].length, replacement: "[REDACTED_CARD]" });
  }
  return matches;
}

function findHomePaths(text: string): Array<{ start: number; end: number; replacement: string }> {
  const result = anonymizeHomePaths(text);
  if (result.count === 0 || result.text === text) return [];
  return [{ start: 0, end: text.length, replacement: result.text }];
}

function findRegexReplace(
  text: string,
  pattern: RegExp,
  replace: (match: RegExpExecArray) => string,
): Array<{ start: number; end: number; replacement: string }> {
  const matches: Array<{ start: number; end: number; replacement: string }> = [];
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    const replacement = replace(match);
    if (replacement === match[0]) continue;
    matches.push({ start: match.index, end: match.index + match[0].length, replacement });
  }
  return matches;
}

function redactUnknown(
  value: unknown,
  hits: RedactionHit[],
  context: { envContext: boolean },
): unknown {
  if (typeof value === "string") {
    if (context.envContext) {
      const env = redactEnvContent(value, hits);
      const result = redactText(env);
      mergeHits(hits, result.hits);
      return result.text;
    }
    const result = redactText(value);
    mergeHits(hits, result.hits);
    return result.text;
  }
  if (typeof value === "number" && context.envContext) {
    addHit(hits, "env_file", 1);
    return "[REDACTED_ENV]";
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item, hits, context));
  }
  if (!isObject(value)) return value;

  const envContext = context.envContext || objectTouchesEnvFile(value);
  const out: Record<string, unknown> = {};
  for (const [rawKey, child] of Object.entries(value)) {
    const keyResult = redactText(rawKey);
    if (keyResult.hits.length > 0) mergeHits(hits, keyResult.hits);
    const key = uniqueKey(out, keyResult.text);
    if (isSensitiveKey(rawKey) && (typeof child === "string" || typeof child === "number")) {
      if (!isRedactedPlaceholder(String(child))) addHit(hits, "sensitive_key", 1);
      out[key] = "[REDACTED_SECRET]";
      continue;
    }
    const childEnv =
      envContext && (ENV_CONTENT_KEYS.has(rawKey) || rawKey === "output" || rawKey === "arguments");
    out[key] = redactUnknown(child, hits, { envContext: childEnv });
  }
  return out;
}

function scanUnknown(
  value: unknown,
  path: string,
  line: number,
  findings: RedactionFinding[],
  context: { envContext: boolean },
): void {
  if (typeof value === "string") {
    if (context.envContext && envContentHasResidual(value)) {
      findings.push({ rule: "env_file", line, path });
    }
    findings.push(...scanText(value, path, line));
    return;
  }
  if (typeof value === "number" && context.envContext) {
    findings.push({ rule: "env_file", line, path });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanUnknown(item, `${path}[${index}]`, line, findings, context));
    return;
  }
  if (!isObject(value)) return;

  const envContext = context.envContext || objectTouchesEnvFile(value);
  for (const [key, child] of Object.entries(value)) {
    const safeKey = safePathKey(key);
    const childPath = path === "$" ? safeKey : `${path}.${safeKey}`;
    if (scanText(key, `${childPath}#key`, line).length > 0) {
      findings.push(...scanText(key, `${childPath}#key`, line));
    }
    if (isSensitiveKey(key) && (typeof child === "string" || typeof child === "number")) {
      if (!isRedactedPlaceholder(String(child))) {
        findings.push({ rule: "sensitive_key", line, path: childPath });
      }
      continue;
    }
    scanUnknown(child, childPath, line, findings, {
      envContext: envContext && (ENV_CONTENT_KEYS.has(key) || key === "output" || key === "arguments"),
    });
  }
}

function redactEnvContent(value: string, hits: RedactionHit[]): string {
  if (looksLikeEnvFile(value) || hasEnvAssignments(value)) {
    const matches = findEnvFileValues(value, { force: true });
    if (matches.length === 0) return value;
    addHit(hits, "env_file", matches.length);
    return applyReplacements(value, matches);
  }
  if (isRedactedPlaceholder(value) || value.trim() === "") return value;
  addHit(hits, "env_file", 1);
  return "[REDACTED_ENV]";
}

function envContentHasResidual(value: string): boolean {
  if (isRedactedPlaceholder(value) || value.trim() === "") return false;
  if (looksLikeEnvFile(value) || hasEnvAssignments(value)) {
    return findEnvFileValues(value, { force: true }).length > 0;
  }
  return true;
}

function objectTouchesEnvFile(value: Record<string, unknown>): boolean {
  for (const [key, child] of Object.entries(value)) {
    if (PATH_KEYS.has(key) && typeof child === "string" && isEnvPath(child)) return true;
    if ((key === "command" || key === "cmd") && typeof child === "string" && mentionsEnvFile(child)) return true;
    if ((key === "arguments" || key === "canonical") && isObject(child) && objectTouchesEnvFile(child)) {
      return true;
    }
    if (key === "canonical" && isObject(child)) {
      for (const variant of Object.values(child)) {
        if (isObject(variant) && objectTouchesEnvFile(variant)) return true;
      }
    }
  }
  return false;
}

function mentionsEnvFile(text: string): boolean {
  return /(?:^|[\s"'`=])(?:\.\/|\.\\)?\.env(?:\.[A-Za-z0-9_-]+)?(?:$|[\s"'`])/.test(text);
}

function isEnvPath(path: string): boolean {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base === ".env" || base.startsWith(".env.");
}

function looksLikeEnvFile(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));
  if (lines.length < 2) return false;
  const assignments = lines.filter((line) =>
    /^[+\- ]?[ \t]*(?:export[ \t]+)?[A-Z_][A-Z0-9_]*[ \t]*=/.test(line),
  );
  return assignments.length >= 2 && assignments.length / lines.length >= 0.6;
}

function hasEnvAssignments(text: string): boolean {
  return /^[+\- ]?[ \t]*(?:export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*[ \t]*=/m.test(text);
}

function readEnvValue(text: string, start: number): { raw: string; end: number } {
  if (start >= text.length) return { raw: "", end: start };
  const quote = text[start];
  if (quote === '"' || quote === "'") {
    let end = start + 1;
    while (end < text.length) {
      if (text[end] === "\\" && end + 1 < text.length) {
        end += 2;
        continue;
      }
      if (text[end] === quote) {
        end += 1;
        break;
      }
      end += 1;
    }
    return { raw: text.slice(start, end), end };
  }
  let end = start;
  while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end += 1;
  return { raw: text.slice(start, end), end };
}

function isPemSpan(span: string): boolean {
  return /^[\sA-Za-z0-9+/=:-]*$/.test(span);
}

function truncatedPrivateKeyEnd(text: string, afterBegin: number): number | undefined {
  let index = afterBegin;
  while (index < text.length && /\s/.test(text[index] ?? "")) index += 1;
  if (index >= text.length) return undefined;
  const rest = text.slice(index);
  if (!/^(?:Proc-Type:|DEK-Info:|[A-Za-z0-9+/=]{16,})/.test(rest)) return undefined;
  let end = index;
  while (end < text.length) {
    const lineEnd = text.indexOf("\n", end);
    const line = text.slice(end, lineEnd === -1 ? text.length : lineEnd).trim();
    if (line === "") {
      end = lineEnd === -1 ? text.length : lineEnd + 1;
      continue;
    }
    if (/^(?:Proc-Type:|DEK-Info:|[A-Za-z0-9+/=]+)$/.test(line) || line.startsWith("-----END ")) {
      end = lineEnd === -1 ? text.length : lineEnd + 1;
      if (line.startsWith("-----END ")) break;
      continue;
    }
    break;
  }
  return end > afterBegin ? end : undefined;
}

function annotateAtifRecord(original: unknown, redacted: unknown): unknown {
  if (!isObject(redacted)) return redacted;
  const originalObj = isObject(original) ? original : {};
  if (redacted["type"] === "trajectory" && isObject(redacted["trajectory"])) {
    annotateTrajectory(
      isObject(originalObj["trajectory"]) ? originalObj["trajectory"] : {},
      redacted["trajectory"],
    );
  }
  if (redacted["type"] === "step" && isObject(redacted["step"])) {
    annotateStep(isObject(originalObj["step"]) ? originalObj["step"] : {}, redacted["step"]);
  }
  if (redacted["type"] === "meta" && isObject(redacted["meta"]) && isObject(redacted["meta"]["manifest"])) {
    const manifest = redacted["meta"]["manifest"];
    const originalManifest = isObject(originalObj["meta"]) && isObject(originalObj["meta"]["manifest"])
      ? originalObj["meta"]["manifest"]
      : {};
    annotateManifest(originalManifest, manifest);
  }
  return redacted;
}

function annotateManifest(original: Record<string, unknown>, manifest: Record<string, unknown>): void {
  const trajectories = manifest["trajectories"];
  const originalTrajectories = Array.isArray(original["trajectories"]) ? original["trajectories"] : [];
  if (!Array.isArray(trajectories)) return;
  trajectories.forEach((entry, index) => {
    if (!isObject(entry) || !isObject(entry["trajectory"])) return;
    const originalEntry = isObject(originalTrajectories[index]) ? originalTrajectories[index] : {};
    annotateTrajectory(
      isObject(originalEntry["trajectory"]) ? originalEntry["trajectory"] : {},
      entry["trajectory"],
    );
  });
}

function annotateTrajectory(original: Record<string, unknown>, trajectory: Record<string, unknown>): void {
  if (isObject(trajectory["agent"])) {
    annotateOwnedFields(
      isObject(original["agent"]) ? original["agent"] : {},
      trajectory["agent"],
      ["name", "version", "role", "identifier", "model", "system_instructions", "skills", "mcp_servers", "subagents", "tools"],
    );
  }
  annotateOwnedFields(original, trajectory, [
    "title",
    "principal",
    "status",
    "error",
    "agent",
    "environments",
    "notes",
    "extensions",
  ]);
  if (Array.isArray(trajectory["environments"])) {
    // environments live on the trajectory owner
  }
}

function annotateStep(original: Record<string, unknown>, step: Record<string, unknown>): void {
  if (Array.isArray(step["content"])) {
    const originalContent = Array.isArray(original["content"]) ? original["content"] : [];
    step["content"].forEach((part, index) => {
      if (isObject(part)) annotateContentPart(isObject(originalContent[index]) ? originalContent[index] : {}, part);
    });
  }
  if (Array.isArray(step["actions"])) {
    const originalActions = Array.isArray(original["actions"]) ? original["actions"] : [];
    step["actions"].forEach((action, index) => {
      if (isObject(action)) annotateAction(isObject(originalActions[index]) ? originalActions[index] : {}, action);
    });
  }
  annotateOwnedFields(original, step, [
    "agent_name",
    "model",
    "compaction",
    "content",
    "actions",
    "citations",
    "error",
    "extensions",
  ]);
}

function annotateAction(original: Record<string, unknown>, action: Record<string, unknown>): void {
  if (Array.isArray(action["output"])) {
    const originalOutput = Array.isArray(original["output"]) ? original["output"] : [];
    action["output"].forEach((part, index) => {
      if (isObject(part)) annotateContentPart(isObject(originalOutput[index]) ? originalOutput[index] : {}, part);
    });
  }
  const fields = ["uri", "arguments", "approval", "output", "canonical", "error", "model", "extensions"];
  if (isObject(action["arguments"]) && isObject(original["arguments"])) {
    for (const key of Object.keys(action["arguments"])) {
      if (changed(original["arguments"][key], action["arguments"][key])) {
        recordRedaction(action, `arguments.${key}`, original["arguments"][key], action["arguments"][key]);
      }
    }
  }
  annotateOwnedFields(original, action, fields.filter((field) => field !== "arguments"));
}

function annotateContentPart(original: Record<string, unknown>, part: Record<string, unknown>): void {
  if (changed(original["text"], part["text"])) {
    recordRedaction(part, "text", original["text"], part["text"]);
  }
  if (isObject(part["reasoning"]) && changed(original["reasoning"], part["reasoning"])) {
    recordRedaction(part, "reasoning.text", isObject(original["reasoning"]) ? original["reasoning"]["text"] : undefined, part["reasoning"]["text"]);
  }
  if (changed(original["data"], part["data"])) {
    recordRedaction(part, "data", original["data"], part["data"]);
  }
  if (changed(original["source"], part["source"])) {
    recordRedaction(part, "source", original["source"], part["source"]);
  }
}

function annotateOwnedFields(
  original: Record<string, unknown>,
  owner: Record<string, unknown>,
  fields: string[],
): void {
  for (const field of fields) {
    if (!(field in owner) && !(field in original)) continue;
    if (changed(original[field], owner[field])) {
      recordRedaction(owner, field, original[field], owner[field]);
    }
  }
}

function recordRedaction(
  owner: Record<string, unknown>,
  field: string,
  before: unknown,
  after: unknown,
): void {
  const codes = collectHitCodes(before, after);
  const existing = isObject(owner["modified_fields"]) ? { ...owner["modified_fields"] } : {};
  const current = isObject(existing[field]) ? existing[field] : {};
  const redactions = Array.isArray(current["redactions"]) ? [...current["redactions"]] : [];
  for (const code of codes) {
    if (redactions.some((entry) => isObject(entry) && entry["code"] === code)) continue;
    redactions.push({
      strategy: "masked",
      reason: reasonForCode(code),
      code,
      count: 1,
    });
  }
  if (redactions.length === 0) {
    redactions.push({ strategy: "masked", reason: "policy", code: "redacted", count: 1 });
  }
  existing[field] = { ...current, redactions };
  owner["modified_fields"] = existing;
}

function collectHitCodes(before: unknown, after: unknown): string[] {
  const codes = new Set<string>();
  const beforeText = stringifyForScan(before);
  const afterText = stringifyForScan(after);
  if (beforeText === afterText) return [];
  for (const finding of scanText(beforeText)) codes.add(finding.rule);
  if (typeof before === "string" && isSensitivePlaceholder(after)) codes.add("sensitive_key");
  if (codes.size === 0) codes.add("redacted");
  return [...codes];
}

function stringifyForScan(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

function reasonForCode(code: string): "pii" | "secret" | "policy" {
  if (code === "email" || code === "phone" || code === "ssn" || code === "credit_card" || code === "home_path") {
    return "pii";
  }
  if (code === "redacted") return "policy";
  return "secret";
}

function buildIdentifierMap(records: unknown[]): Map<string, string> {
  const ids = new Set<string>();
  for (const record of records) collectIdentifiers(record, ids);
  return mapSensitiveIdentifiers(ids);
}

function buildIdentifierMapFromValue(value: unknown): Map<string, string> {
  const ids = new Set<string>();
  collectIdentifiers(value, ids);
  return mapSensitiveIdentifiers(ids);
}

function mapSensitiveIdentifiers(ids: Set<string>): Map<string, string> {
  const map = new Map<string, string>();
  for (const id of ids) {
    if (redactText(id).text !== id || scanText(id).length > 0) {
      map.set(id, `redacted_${createHash("sha256").update(id).digest("hex").slice(0, 16)}`);
    }
  }
  return map;
}

function collectIdentifiers(value: unknown, ids: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectIdentifiers(item, ids);
    return;
  }
  if (!isObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (IDENTIFIER_KEYS.has(key) && typeof child === "string") ids.add(child);
    if (IDENTIFIER_ARRAY_KEYS.has(key) && Array.isArray(child)) {
      for (const item of child) {
        if (typeof item === "string") ids.add(item);
      }
    }
    collectIdentifiers(child, ids);
  }
}

function remapIdentifiers(value: unknown, map: Map<string, string>, hits: RedactionHit[]): unknown {
  if (map.size === 0) return value;
  return remapUnknown(value, map, hits, undefined);
}

function remapUnknown(
  value: unknown,
  map: Map<string, string>,
  hits: RedactionHit[],
  key: string | undefined,
): unknown {
  if (typeof value === "string") {
    if (key && (IDENTIFIER_KEYS.has(key) || IDENTIFIER_ARRAY_KEYS.has(key))) {
      const mapped = map.get(value);
      if (mapped) {
        addHit(hits, "identifier", 1);
        return mapped;
      }
    }
    if (key === "cluster_key" || key === "clusterKey" || key === "clusterId" || key === "id") {
      return replaceMappedIds(value, map, hits);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => remapUnknown(item, map, hits, key));
  }
  if (!isObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [childKey, child] of Object.entries(value)) {
    out[childKey] = remapUnknown(child, map, hits, childKey);
  }
  return out;
}

function replaceMappedIds(value: string, map: Map<string, string>, hits: RedactionHit[]): string {
  let text = value;
  const ids = [...map.keys()].sort((a, b) => b.length - a.length);
  for (const id of ids) {
    if (!text.includes(id)) continue;
    text = text.split(id).join(map.get(id) ?? id);
    addHit(hits, "identifier", 1);
  }
  return text;
}

function parseJsonl(input: string): {
  rows: Array<
    | { kind: "blank"; raw: string; line: number }
    | { kind: "text"; raw: string; line: number }
    | { kind: "json"; raw: string; line: number; value: unknown }
  >;
  records: unknown[];
} {
  const lines = input.split(/\r?\n/);
  const rows: Array<
    | { kind: "blank"; raw: string; line: number }
    | { kind: "text"; raw: string; line: number }
    | { kind: "json"; raw: string; line: number; value: unknown }
  > = [];
  const records: unknown[] = [];
  const usable = lines[lines.length - 1] === "" ? lines.slice(0, -1) : lines;
  usable.forEach((line, index) => {
    const lineNo = index + 1;
    if (line.trim() === "") {
      rows.push({ kind: "blank", raw: line, line: lineNo });
      return;
    }
    try {
      const value = JSON.parse(line) as unknown;
      rows.push({ kind: "json", raw: line, line: lineNo, value });
      records.push(value);
    } catch {
      rows.push({ kind: "text", raw: line, line: lineNo });
    }
  });
  return { rows, records };
}

function isAtifDocument(records: unknown[]): boolean {
  const first = records[0];
  return isObject(first) && first["type"] === "meta" && isObject(first["meta"]) && first["meta"]["schema_version"] === "ATIF-v2.0";
}

function finalizeJsonl(lines: string[], input: string): string {
  const text = lines.join("\n");
  return text.endsWith("\n") || input.endsWith("\n") ? text.replace(/\n*$/, "\n") : text;
}

function mergeHits(target: RedactionHit[], incoming: RedactionHit[]): void {
  for (const hit of incoming) addHit(target, hit.code, hit.count);
}

function addHit(target: RedactionHit[], code: string, count: number): void {
  if (count <= 0) return;
  const existing = target.find((item) => item.code === code);
  if (existing) existing.count += count;
  else target.push({ code, count });
}

function uniqueKey(out: Record<string, unknown>, key: string): string {
  if (!Object.hasOwn(out, key)) return key;
  let index = 2;
  while (Object.hasOwn(out, `${key}#${index}`)) index += 1;
  return `${key}#${index}`;
}

function safePathKey(key: string): string {
  return redactText(key).text === key ? key : "[redacted-key]";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function changed(before: unknown, after: unknown): boolean {
  return JSON.stringify(before) !== JSON.stringify(after);
}

function isAllowedEmail(email: string): boolean {
  const [local, domain] = email.toLowerCase().split("@");
  if (!local || !domain) return true;
  if (EMAIL_ALLOWLIST_DOMAINS.has(domain)) return true;
  if (EMAIL_ALLOWLIST_LOCAL.has(local) && (domain === "example.com" || domain.endsWith(".example"))) return true;
  if (domain.endsWith(".example") || domain.endsWith(".invalid") || domain.endsWith(".localhost") || domain.endsWith(".test")) {
    return true;
  }
  return false;
}

function isRedactedPlaceholder(value: string): boolean {
  return isPlaceholderValue(value);
}

function isPlaceholderValue(value: string): boolean {
  return /^\[(?:REDACTED_[A-Z0-9_]+|SAFE)\]$/.test(unquote(value.trim()));
}

function extractUrlPassword(snippet: string): string {
  const match = /:\/\/[^\/\s:@]*:([^\/\s@]+)@/.exec(snippet);
  return match?.[1] ?? snippet;
}

function matchValueFromAssignment(snippet: string): string {
  const match = /[=:]\s*(?:"([^"]*)"|'([^']*)'|(\S+))\s*$/.exec(snippet);
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? snippet;
}

function isSensitivePlaceholder(value: unknown): boolean {
  return typeof value === "string" && isRedactedPlaceholder(value);
}

function unquote(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function stripEnvComment(value: string): string {
  const hash = value.search(/\s+#/);
  return hash === -1 ? value : value.slice(0, hash);
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}
