export const ATIF_SCHEMA_VERSION = "ATIF-v2.0" as const;
export const ATIF_DOCUMENT_TYPE_TRAJECTORIES = "trajectories" as const;
export const ATIF_DOCUMENT_TYPE_EVENTS = "events" as const;

/** Recommended ATIF v2.0 inline preview threshold. */
export const ATIF_INLINE_PREVIEW_BYTES = 16 * 1024;

/** Default decompressed archive size limit (256 MiB). */
export const ATIF_ARCHIVE_MAX_DECOMPRESSED_BYTES = 256 * 1024 * 1024;

/**
 * Reverse-DNS namespace convention for TraceKit extension rows and inline
 * session metadata. Writers emit only these namespaces.
 */
export const TRACEKIT_FAILURES_NAMESPACE = "io.tracekit.failures";
export const TRACEKIT_SESSION_NAMESPACE = "io.tracekit.session";

/** Older namespaces accepted on read and rewritten on export. */
export const TRACEKIT_FAILURES_NAMESPACE_ALIASES = [
  TRACEKIT_FAILURES_NAMESPACE,
  "tracekit.failures",
  "io.github.mherzog4.tracekit.failures",
] as const;

export const TRACEKIT_SESSION_NAMESPACE_ALIASES = [
  TRACEKIT_SESSION_NAMESPACE,
  "tracekit.session",
  "io.github.mherzog4.tracekit.session",
] as const;

/** Pinned official ATIF v2.0 spec revision used by schema and fixture tests. */
export const ATIF_SPEC_REPOSITORY = "https://github.com/harbor-framework/atif";
export const ATIF_SPEC_COMMIT = "19b2ecc0050fa49dcf5921daf2f50cd1877b493c";
export const ATIF_SPEC_RELEASED = "2026-12-18";
