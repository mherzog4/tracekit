import { toCsv } from "./stable";
import type { AtlasMetrics } from "./types";

export function renderAtlasCsv(metrics: AtlasMetrics): Record<string, string> {
  return {
    "metrics-by-harness.csv": toCsv(
      [
        "harness",
        "session_count",
        "finding_count",
        "wasted_tokens",
        "reported_usd",
        "estimated_usd",
        "known_usd",
        "unknown_tokens",
        "unknown_steps",
      ],
      metrics.by_harness.map((bucket) => [
        bucket.key,
        bucket.session_count,
        bucket.finding_count,
        bucket.wasted_tokens,
        bucket.cost.reported_usd,
        bucket.cost.estimated_usd,
        bucket.cost.known_usd,
        bucket.cost.unknown_tokens,
        bucket.cost.unknown_steps,
      ]),
    ),
    "metrics-by-failure-mode.csv": toCsv(
      [
        "detector",
        "session_count",
        "finding_count",
        "wasted_tokens",
        "reported_usd",
        "estimated_usd",
        "known_usd",
        "unknown_tokens",
        "unknown_steps",
      ],
      metrics.by_failure_mode.map((bucket) => [
        bucket.key,
        bucket.session_count,
        bucket.finding_count,
        bucket.wasted_tokens,
        bucket.cost.reported_usd,
        bucket.cost.estimated_usd,
        bucket.cost.known_usd,
        bucket.cost.unknown_tokens,
        bucket.cost.unknown_steps,
      ]),
    ),
    "metrics-by-harness-mode.csv": toCsv(
      [
        "harness",
        "detector",
        "finding_count",
        "wasted_tokens",
        "reported_usd",
        "estimated_usd",
        "known_usd",
        "unknown_tokens",
        "unknown_steps",
      ],
      metrics.by_harness_and_mode.map((row) => [
        row.harness,
        row.detector,
        row.finding_count,
        row.wasted_tokens,
        row.cost.reported_usd,
        row.cost.estimated_usd,
        row.cost.known_usd,
        row.cost.unknown_tokens,
        row.cost.unknown_steps,
      ]),
    ),
    "sessions.csv": toCsv(
      ["session_id", "harness", "model", "finding_count", "wasted_tokens", "known_usd", "unknown_tokens", "detectors"],
      metrics.sessions.map((session) => [
        session.session_id,
        session.harness,
        session.model,
        session.finding_count,
        session.wasted_tokens,
        session.cost.known_usd,
        session.cost.unknown_tokens,
        session.detectors.join("|"),
      ]),
    ),
  };
}
