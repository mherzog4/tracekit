import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { ATIF_SPEC_COMMIT, ATIF_SPEC_RELEASED, ATIF_SPEC_REPOSITORY } from "./constants";
import atifRecordSchema from "./jsonschema/atif-record.schema.json";
import canonicalActionsSchema from "./jsonschema/canonical-actions.schema.json";
import commonDefsSchema from "./jsonschema/common-defs.schema.json";
export interface OfficialSchemaIssue {
  line: number;
  code: string;
  message: string;
}

type AjvValidate = ((data: unknown) => boolean) & {
  errors?: Array<{ instancePath?: string; message?: string }> | null;
};

let compiled: AjvValidate | undefined;

export const ATIF_OFFICIAL_SCHEMA_PIN = {
  repository: ATIF_SPEC_REPOSITORY,
  commit: ATIF_SPEC_COMMIT,
  released: ATIF_SPEC_RELEASED,
  files: [
    "atif-record.schema.json",
    "canonical-actions.schema.json",
    "common-defs.schema.json",
  ],
} as const;

export function validateOfficialAtifRecord(record: unknown): string | undefined {
  const validate = getValidator();
  if (validate(record)) return undefined;
  const errors = validate.errors ?? [];
  if (errors.length === 0) return "record failed official ATIF v2.0 JSON Schema";
  return errors
    .slice(0, 8)
    .map((error) => `${error.instancePath || "/"} ${error.message ?? "invalid"}`)
    .join("; ");
}

export function validateOfficialAtifJsonl(text: string): OfficialSchemaIssue[] {
  const issues: OfficialSchemaIssue[] = [];
  const rawLines = text.split(/\r?\n/);
  const lines = rawLines[rawLines.length - 1] === "" ? rawLines.slice(0, -1) : rawLines;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const message = validateOfficialAtifRecord(parsed);
    if (message) {
      issues.push({
        line: i + 1,
        code: "official_schema",
        message,
      });
    }
  }
  return issues;
}

function getValidator(): AjvValidate {
  if (compiled) return compiled;
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  ajv.addSchema(commonDefsSchema);
  ajv.addSchema(canonicalActionsSchema);
  compiled = ajv.compile(atifRecordSchema) as AjvValidate;
  return compiled;
}
