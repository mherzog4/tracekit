export const EXIT = {
  success: 0,
  failure: 1,
  usage: 2,
  missingInput: 3,
  invalidData: 4,
  partial: 5,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export type ErrorCode =
  | "usage"
  | "missing_input"
  | "invalid_data"
  | "partial_success"
  | "store_corrupt"
  | "store_missing"
  | "path_missing"
  | "empty_discovery"
  | "ingest_skipped"
  | "internal";

export class TracekitError extends Error {
  readonly code: ErrorCode;
  readonly exitCode: ExitCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    exitCode: ExitCode,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "TracekitError";
    this.code = code;
    this.exitCode = exitCode;
    this.details = details;
  }
}

export function isTracekitError(error: unknown): error is TracekitError {
  return error instanceof TracekitError;
}

export function missingPathError(path: string): TracekitError {
  return new TracekitError(
    "path_missing",
    `path does not exist: ${path}. Pass an existing session file or directory with --path.`,
    EXIT.missingInput,
    { path },
  );
}

export function missingStoreError(path: string): TracekitError {
  return new TracekitError(
    "store_missing",
    `store not found: ${path}. Run \`tracekit ingest --out ${path}\` first, or pass an ATIF export with --in.`,
    EXIT.missingInput,
    { path },
  );
}

export function emptyDiscoveryError(): TracekitError {
  return new TracekitError(
    "empty_discovery",
    "no sessions discovered. Check --path/--harness, or confirm Claude Code, Codex CLI, pi, or opencode sessions exist in the default locations. Cursor and Devin imports need --path or --harness cursor|devin.",
    EXIT.missingInput,
  );
}

export function storeCorruptError(path: string, reason: string): TracekitError {
  return new TracekitError(
    "store_corrupt",
    `store is corrupt at ${path}: ${reason}. Refusing to scan leftover session files.`,
    EXIT.invalidData,
    { path, reason },
  );
}

export function usageError(message: string): TracekitError {
  return new TracekitError("usage", message, EXIT.usage);
}

export function invalidDataError(message: string, details?: Record<string, unknown>): TracekitError {
  return new TracekitError("invalid_data", message, EXIT.invalidData, details);
}

export function toTracekitError(error: unknown): TracekitError {
  if (isTracekitError(error)) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/escapes store directory|corrupt|invalid ATIF|ATIF validation/i.test(message)) {
    return invalidDataError(message);
  }
  if (/ENOENT|not found|no such file/i.test(message)) {
    return new TracekitError("missing_input", message, EXIT.missingInput);
  }
  return new TracekitError("internal", message, EXIT.failure);
}

export function formatError(error: TracekitError, json: boolean): string {
  if (json) {
    return JSON.stringify(
      {
        ok: false,
        error: {
          code: error.code,
          message: error.message,
          exit_code: error.exitCode,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      null,
      2,
    );
  }
  return error.message;
}
