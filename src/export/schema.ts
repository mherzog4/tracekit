import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import dpoSchema from "./jsonschema/dpo-pair.schema.json";
import evalSchema from "./jsonschema/eval-case.schema.json";
import sftSchema from "./jsonschema/sft-example.schema.json";

export interface ExportSchemaIssue {
  line: number;
  message: string;
}

export interface ExportSchemaResult {
  ok: boolean;
  issues: ExportSchemaIssue[];
}

type AjvValidate = ((data: unknown) => boolean) & {
  errors?: Array<{ instancePath?: string; message?: string }> | null;
};

const validators = new Map<string, AjvValidate>();

export function validateEvalJsonl(text: string): ExportSchemaResult {
  return validateJsonl(text, "eval", evalSchema);
}

export function validateSftJsonl(text: string): ExportSchemaResult {
  return validateJsonl(text, "sft", sftSchema);
}

export function validateDpoJsonl(text: string): ExportSchemaResult {
  return validateJsonl(text, "dpo", dpoSchema);
}

function validateJsonl(text: string, key: string, schema: object): ExportSchemaResult {
  const validate = getValidator(key, schema);
  const issues: ExportSchemaIssue[] = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      issues.push({
        line: index + 1,
        message: error instanceof Error ? error.message : "invalid JSON",
      });
      continue;
    }
    if (!validate(parsed)) {
      const detail = (validate.errors ?? [])
        .slice(0, 6)
        .map((error) => `${error.instancePath || "/"} ${error.message ?? "invalid"}`)
        .join("; ");
      issues.push({ line: index + 1, message: detail || "schema validation failed" });
    }
  }
  return { ok: issues.length === 0, issues };
}

function getValidator(key: string, schema: object): AjvValidate {
  const cached = validators.get(key);
  if (cached) return cached;
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  const compiled = ajv.compile(schema) as AjvValidate;
  validators.set(key, compiled);
  return compiled;
}
