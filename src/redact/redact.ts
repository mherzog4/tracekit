export interface RedactionHit {
  code: string;
  count: number;
}

export interface RedactionResult {
  text: string;
  hits: RedactionHit[];
}

const RULES: Array<{ code: string; pattern: RegExp; replace: string | ((match: string) => string) }> = [
  {
    code: "private_key",
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replace: "[REDACTED_PRIVATE_KEY]",
  },
  { code: "aws_access_key", pattern: /\bAKIA[0-9A-Z]{16}\b/g, replace: "[REDACTED_AWS_KEY]" },
  { code: "github_token", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replace: "[REDACTED_GITHUB_TOKEN]" },
  { code: "github_pat", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replace: "[REDACTED_GITHUB_TOKEN]" },
  { code: "openai_key", pattern: /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/g, replace: "[REDACTED_API_KEY]" },
  { code: "slack_token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replace: "[REDACTED_SLACK_TOKEN]" },
  { code: "bearer", pattern: /\bBearer\s+[A-Za-z0-9._\-+=\/]{12,}\b/g, replace: "Bearer [REDACTED_TOKEN]" },
  {
    code: "env_secret",
    pattern:
      /\b([A-Z0-9_]*(?:API[_-]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE[_-]?KEY)[A-Z0-9_]*)\s*[=:]\s*(?:"([^"]*)"|'([^']*)'|([^\s"'\\]+))/gi,
    replace: "$1=[REDACTED_SECRET]",
  },
  {
    code: "unix_home",
    pattern: /(?:\/home\/|\/Users\/)([A-Za-z0-9._-]+)/g,
    replace: (match) => match.replace(/\/(?:home|Users)\/[A-Za-z0-9._-]+/, "/home/[REDACTED_USER]"),
  },
  {
    code: "windows_home",
    pattern: /[A-Za-z]:\\Users\\[^\\\s]+/g,
    replace: "C:\\Users\\[REDACTED_USER]",
  },
];

export function redactText(input: string): RedactionResult {
  let text = input;
  const hits: RedactionHit[] = [];
  for (const rule of RULES) {
    const matches = text.match(rule.pattern);
    if (!matches || matches.length === 0) continue;
    hits.push({ code: rule.code, count: matches.length });
    text = text.replace(rule.pattern, rule.replace as string);
  }
  return { text, hits };
}

export function redactJsonl(input: string): RedactionResult {
  const hits: RedactionHit[] = [];
  const lines = input.split(/\r?\n/);
  const out: string[] = [];
  for (const line of lines) {
    if (line.trim() === "") {
      out.push(line);
      continue;
    }
    try {
      const parsed = JSON.parse(line) as unknown;
      const redacted = redactUnknown(parsed, hits);
      out.push(JSON.stringify(redacted));
    } catch {
      const result = redactText(line);
      mergeHits(hits, result.hits);
      out.push(result.text);
    }
  }
  const text = out.join("\n");
  return { text: text.endsWith("\n") || input.endsWith("\n") ? text.replace(/\n*$/, "\n") : text, hits };
}

export function redactValue<T>(value: T): T {
  return redactUnknown(value, []) as T;
}

function redactUnknown(value: unknown, hits: RedactionHit[]): unknown {
  if (typeof value === "string") {
    const result = redactText(value);
    mergeHits(hits, result.hits);
    return result.text;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item, hits));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = redactUnknown(child, hits);
    }
    return out;
  }
  return value;
}

function mergeHits(target: RedactionHit[], incoming: RedactionHit[]): void {
  for (const hit of incoming) {
    const existing = target.find((item) => item.code === hit.code);
    if (existing) existing.count += hit.count;
    else target.push({ ...hit });
  }
}
