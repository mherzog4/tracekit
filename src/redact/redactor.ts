import { homedir, userInfo } from "node:os"
import type { AtifDocument, ContentPart, FieldModification } from "../atif/types.ts"

export interface RedactOptions {
  home?: string
  username?: string
}

export interface RedactStats {
  replacements: number
  rules: Record<string, number>
}

const SECRET_RULES: Array<{ code: string; pattern: RegExp; replace: string }> = [
  { code: "aws_access_key", pattern: /\bAKIA[0-9A-Z]{16}\b/g, replace: "[REDACTED_AWS_KEY]" },
  { code: "openai_key", pattern: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/g, replace: "[REDACTED_API_KEY]" },
  { code: "github_pat", pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replace: "[REDACTED_GITHUB_TOKEN]" },
  { code: "github_fine_grained", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replace: "[REDACTED_GITHUB_TOKEN]" },
  { code: "slack_token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replace: "[REDACTED_SLACK_TOKEN]" },
  { code: "bearer", pattern: /\bBearer\s+[A-Za-z0-9._\-+/=]{12,}\b/g, replace: "Bearer [REDACTED_TOKEN]" },
  { code: "private_key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, replace: "[REDACTED_PRIVATE_KEY]" },
  {
    code: "env_secret",
    pattern: /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*)\s*[=:]\s*([^\s"'\\]+)/g,
    replace: "$1=[REDACTED_SECRET]",
  },
]

function bump(stats: RedactStats, code: string, count: number) {
  if (count <= 0) return
  stats.replacements += count
  stats.rules[code] = (stats.rules[code] ?? 0) + count
}

export function redactText(input: string, options: RedactOptions = {}, stats?: RedactStats): string {
  let text = input
  const home = options.home ?? homedir()
  const username = options.username ?? safeUsername()

  for (const rule of SECRET_RULES) {
    const matches = text.match(rule.pattern)
    if (matches) {
      if (stats) bump(stats, rule.code, matches.length)
      text = text.replace(rule.pattern, rule.replace)
    }
  }

  if (home && home !== "/") {
    const escaped = home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const homePattern = new RegExp(escaped, "g")
    const matches = text.match(homePattern)
    if (matches) {
      if (stats) bump(stats, "home_path", matches.length)
      text = text.replace(homePattern, "~")
    }
  }

  if (username && username.length >= 2) {
    const userPath = new RegExp(`([\\\\/])${username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[\\\\/]|$)`, "g")
    const matches = text.match(userPath)
    if (matches) {
      if (stats) bump(stats, "username_path", matches.length)
      text = text.replace(userPath, "$1$USER")
    }
  }

  return text
}

function safeUsername(): string | undefined {
  try {
    return userInfo().username
  } catch {
    return process.env.USER ?? process.env.USERNAME
  }
}

const SECRET_KEY =
  /(?:^|[_-])(?:secret|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key|auth|credential|token)(?:[_-]|$)/i

function redactUnknown(value: unknown, options: RedactOptions, stats: RedactStats): unknown {
  if (typeof value === "string") return redactText(value, options, stats)
  if (Array.isArray(value)) return value.map((item) => redactUnknown(item, options, stats))
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY.test(key) && (typeof child === "string" || typeof child === "number")) {
        bump(stats, "secret_field", 1)
        out[key] = "[REDACTED_SECRET]"
      } else {
        out[key] = redactUnknown(child, options, stats)
      }
    }
    return out
  }
  return value
}

export function redactUnknownValue(value: unknown, options: RedactOptions = {}): unknown {
  return redactUnknown(value, options, { replacements: 0, rules: {} })
}

function markRedacted(existing: Record<string, FieldModification> | undefined, field: string, count: number): Record<string, FieldModification> {
  const next = { ...(existing ?? {}) }
  next[field] = {
    ...(next[field] ?? {}),
    redactions: [
      ...((next[field]?.redactions ?? [])),
      { strategy: "masked", reason: "secret", code: "tracekit.redactor", count: Math.max(1, count) },
    ],
  }
  return next
}

function redactPart(part: ContentPart, options: RedactOptions, stats: RedactStats): ContentPart {
  const before = stats.replacements
  const next: ContentPart = { ...part }
  if (typeof next.text === "string") next.text = redactText(next.text, options, stats)
  if (next.reasoning?.text) {
    next.reasoning = { ...next.reasoning, text: redactText(next.reasoning.text, options, stats) }
  }
  if (next.data) next.data = redactUnknown(next.data, options, stats) as Record<string, unknown>
  const delta = stats.replacements - before
  if (delta > 0) {
    next.modified_fields = markRedacted(next.modified_fields, next.text !== undefined ? "text" : next.reasoning ? "reasoning.text" : "data", delta)
  }
  return next
}

export function redactDocument(doc: AtifDocument, options: RedactOptions = {}): { document: AtifDocument; stats: RedactStats } {
  const stats: RedactStats = { replacements: 0, rules: {} }
  const document: AtifDocument = {
    meta: redactUnknown(doc.meta, options, stats) as AtifDocument["meta"],
    sessions: doc.sessions.map((session) => redactUnknown(session, options, stats) as AtifDocument["sessions"][number]),
    trajectories: doc.trajectories.map((bundle) => ({
      record: redactUnknown(bundle.record, options, stats) as typeof bundle.record,
      steps: bundle.steps.map((record) => ({
        ...record,
        step: {
          ...(redactUnknown(record.step, options, stats) as typeof record.step),
          ...(record.step.content ? { content: record.step.content.map((part) => redactPart(part, options, stats)) } : {}),
          ...(record.step.compaction
            ? {
                compaction: {
                  ...record.step.compaction,
                  ...(record.step.compaction.summary
                    ? { summary: redactText(record.step.compaction.summary, options, stats) }
                    : {}),
                },
              }
            : {}),
          ...(record.step.actions
            ? {
                actions: record.step.actions.map((action) => {
                  const before = stats.replacements
                  const next = {
                    ...action,
                    ...(action.arguments ? { arguments: redactUnknown(action.arguments, options, stats) as Record<string, unknown> } : {}),
                    ...(action.output ? { output: action.output.map((part) => redactPart(part, options, stats)) } : {}),
                    ...(action.canonical ? { canonical: redactUnknown(action.canonical, options, stats) as typeof action.canonical } : {}),
                  }
                  const delta = stats.replacements - before
                  if (delta > 0) next.modified_fields = markRedacted(action.modified_fields, "arguments", delta)
                  return next
                }),
              }
            : {}),
        },
      })),
    })),
    extensions: doc.extensions.map((extension) => redactUnknown(extension, options, stats) as AtifDocument["extensions"][number]),
  }
  return { document, stats }
}

export function redactJsonl(text: string, options: RedactOptions = {}): { text: string; stats: RedactStats } {
  const stats: RedactStats = { replacements: 0, rules: {} }
  const lines = text.split(/\r?\n/).map((line) => {
    if (!line.trim()) return line
    try {
      return JSON.stringify(redactUnknown(JSON.parse(line), options, stats))
    } catch {
      return redactText(line, options, stats)
    }
  })
  return { text: lines.join("\n"), stats }
}
