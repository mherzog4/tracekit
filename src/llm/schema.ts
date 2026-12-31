import { Either, Schema } from "effect";
import { MAX_LABEL_CHARS, MAX_SUMMARY_CHARS, type ClusterName } from "./types";

export const ClusterNameOutput = Schema.Struct({
  label: Schema.NonEmptyTrimmedString.pipe(Schema.maxLength(MAX_LABEL_CHARS)),
  summary: Schema.NonEmptyTrimmedString.pipe(Schema.maxLength(MAX_SUMMARY_CHARS)),
});

const decodeClusterName = Schema.decodeUnknownEither(ClusterNameOutput, { errors: "all" });

export function parseClusterNameOutput(value: unknown): ClusterName | undefined {
  const decoded = decodeClusterName(value);
  if (Either.isLeft(decoded)) return undefined;
  const label = sanitizeModelText(decoded.right.label, MAX_LABEL_CHARS);
  const summary = sanitizeModelText(decoded.right.summary, MAX_SUMMARY_CHARS);
  if (!label || !summary) return undefined;
  return { label, summary };
}

export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("empty model output");
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? trimmed).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("model output did not contain a JSON object");
  return JSON.parse(candidate.slice(start, end + 1)) as unknown;
}

export function sanitizeModelText(value: string, maxChars: number): string {
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned.slice(0, maxChars);
}
