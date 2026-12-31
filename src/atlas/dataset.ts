import { TRACEKIT_FAILURES_NAMESPACE_ALIASES } from "../atif/constants";
import { sessionsToAtifJsonl } from "../atif/document";
import { applyAtifPreviews } from "../atif/preview";
import { attachPreserve, getPreserve } from "../atif/preserve";
import { validateAtifJsonl } from "../atif/validator";
import { runDetectors } from "../detectors/index";
import type { NormalizedSession } from "../model/types";
import { redactJsonl, redactText, redactValue } from "../redact/redact";
import { ATLAS_METHODOLOGY } from "./methodology";
import { assertRedactedText } from "./redaction";
import { stableJsonl, stableStringify } from "./stable";
import { ATLAS_DATASET_NAME, ATLAS_FIXED_CREATE_TIME, ATLAS_SCHEMA_VERSION, type AtlasMetrics } from "./types";

export interface AtlasDatasetFiles {
  "README.md": string;
  "dataset_info.json": string;
  "data/sessions.jsonl": string;
  "data/findings.jsonl": string;
  "data/trajectories.atif.jsonl": string;
}

export function buildAtlasDataset(sessions: NormalizedSession[], metrics: AtlasMetrics): AtlasDatasetFiles {
  const sessionRows = metrics.sessions.map((session) =>
    redactValue({
      id: session.session_id,
      session_id: session.session_id,
      harness: session.harness,
      model: session.model,
      finding_count: session.finding_count,
      wasted_tokens: session.wasted_tokens,
      known_usd: session.cost.known_usd,
      reported_usd: session.cost.reported_usd,
      estimated_usd: session.cost.estimated_usd,
      unknown_tokens: session.cost.unknown_tokens,
      unknown_steps: session.cost.unknown_steps,
      detectors: session.detectors,
      corpus_sha256: metrics.corpus.sha256,
      schema_version: ATLAS_SCHEMA_VERSION,
    }),
  );

  const findingRows = sessions.flatMap((session) =>
    runDetectors(session).map((finding) =>
      redactValue({
        id: finding.id,
        session_id: finding.sessionId,
        trajectory_id: finding.trajectoryId,
        harness: session.harness,
        detector: finding.detector,
        severity: finding.severity,
        step_ids: finding.stepIds,
        evidence: finding.evidence,
        cluster_key: finding.clusterKey,
        corpus_sha256: metrics.corpus.sha256,
      }),
    ),
  );
  findingRows.sort((a, b) => String(a.id).localeCompare(String(b.id)));

  const rawAtif = sessionsToAtifJsonl(
    sessions.map((session) => ({ session: sessionForAtlasExport(session), findings: runDetectors(session) })),
    ATLAS_FIXED_CREATE_TIME,
  );
  const redactedAtif = redactJsonl(rawAtif).text;
  const previewed = applyAtifPreviews(redactedAtif).jsonl;
  const validated = validateAtifJsonl(previewed, { strict: true });
  if (!validated.ok) {
    throw new Error(`redacted atlas ATIF failed validation: ${validated.issues[0]?.message ?? "unknown"}`);
  }

  const files: AtlasDatasetFiles = {
    "README.md": redactText(renderDatasetCard(metrics, sessionRows.length, findingRows.length)).text,
    "dataset_info.json": stableStringify(
      redactValue({
        dataset_name: ATLAS_DATASET_NAME,
        schema_version: ATLAS_SCHEMA_VERSION,
        corpus_sha256: metrics.corpus.sha256,
        license: "mit",
        configs: {
          sessions: { features: sessionFeatures(), splits: { train: { num_examples: sessionRows.length } } },
          findings: { features: findingFeatures(), splits: { train: { num_examples: findingRows.length } } },
        },
      }),
    ),
    "data/sessions.jsonl": stableJsonl(sessionRows),
    "data/findings.jsonl": stableJsonl(findingRows),
    "data/trajectories.atif.jsonl": previewed.endsWith("\n") ? previewed : `${previewed}\n`,
  };

  for (const [path, text] of Object.entries(files)) {
    assertRedactedText(path, text);
  }
  return files;
}

function sessionForAtlasExport(session: NormalizedSession): NormalizedSession {
  const preserve = getPreserve(session);
  if (!preserve) return session;
  const clone: NormalizedSession = { ...session, trajectories: session.trajectories };
  attachPreserve(clone, {
    ...preserve,
    extensions: preserve.extensions.filter((extension) => !isFailureExtension(extension)),
  });
  return clone;
}

function isFailureExtension(extension: Record<string, unknown>): boolean {
  const nested = extension["extension"];
  const namespace =
    nested && typeof nested === "object" && nested !== null && "namespace" in nested
      ? String((nested as { namespace?: unknown }).namespace ?? "")
      : String(extension["namespace"] ?? "");
  return (TRACEKIT_FAILURES_NAMESPACE_ALIASES as readonly string[]).includes(namespace);
}

function renderDatasetCard(metrics: AtlasMetrics, sessionCount: number, findingCount: number): string {
  return `---
pretty_name: Harness Failure Atlas
license: mit
task_categories:
  - text-generation
language:
  - en
tags:
  - coding-agents
  - trajectories
  - failure-modes
  - tracekit
size_categories:
  - n<1K
---

# Harness Failure Atlas

Local, Hugging Face-ready export of anonymized TraceKit failure findings and wasted-token metrics.

This card describes a **local** dataset. Publishing to Hugging Face is a separate explicit opt-in after redaction review. This generator never uploads.

## Dataset summary

- Sessions: ${sessionCount}
- Findings: ${findingCount}
- Corpus kind: ${metrics.corpus.kind}
- Corpus SHA-256: \`${metrics.corpus.sha256}\`
- Harnesses: ${metrics.corpus.harnesses.join(", ") || "none"}
- Known wasted USD: ${metrics.totals.cost.known_usd}
- Unknown-cost tokens: ${metrics.totals.cost.unknown_tokens}

${ATLAS_METHODOLOGY.ranking_disclaimer}

## Files

- \`data/sessions.jsonl\` — one redacted row per included session
- \`data/findings.jsonl\` — one redacted row per detector finding
- \`data/trajectories.atif.jsonl\` — redacted ATIF v2.0 trajectories
- \`dataset_info.json\` — split and feature metadata

## Methodology

- Sampling: ${ATLAS_METHODOLOGY.sampling}
- Exclusions: ${ATLAS_METHODOLOGY.exclusions}
- Overlap handling: ${ATLAS_METHODOLOGY.overlap_handling}
- Unknown cost: ${ATLAS_METHODOLOGY.unknown_cost_handling}
- Privacy screening: ${ATLAS_METHODOLOGY.privacy_screening}

## Limitations

${ATLAS_METHODOLOGY.limitations.map((item) => `- ${item}`).join("\n")}

## Privacy

Rows are redacted with TraceKit's default secret, PII, and home-path rules, then scanned with the same residual-data check as \`tracekit export --check-redaction\`. Generation fails closed if residual sensitive data remains. Automatic redaction is not a guarantee. Review a sample before any publication.

## License

MIT
`;
}

function sessionFeatures(): Record<string, string> {
  return {
    id: "string",
    session_id: "string",
    harness: "string",
    model: "string",
    finding_count: "int",
    wasted_tokens: "int",
    known_usd: "float",
    unknown_tokens: "int",
    detectors: "list[string]",
  };
}

function findingFeatures(): Record<string, string> {
  return {
    id: "string",
    session_id: "string",
    trajectory_id: "string",
    harness: "string",
    detector: "string",
    severity: "string",
    evidence: "string",
  };
}
