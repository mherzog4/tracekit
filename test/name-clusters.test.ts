import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clusterFindings } from "../src/cluster/cluster";
import { runDetectors } from "../src/detectors/index";
import { CLUSTER_NAME_SYSTEM_PROMPT, nameReportClusters } from "../src/llm/name-clusters";
import { createHttpLlmProvider, createStubLlmProvider } from "../src/llm/providers";
import { parseClusterNameOutput } from "../src/llm/schema";
import { buildClusterSummary } from "../src/llm/summary";
import { buildReport } from "../src/report/report";
import { FIXTURES, action, makeSession, step } from "./helpers";

function secretSession() {
  return makeSession({
    sessionId: "sess-secret",
    trajectories: [
      {
        trajectoryId: "traj-secret",
        sessionId: "sess-secret",
        harness: "claude-code",
        steps: [
          step(1, "user", "read the missing file"),
          step(2, "agent", "reading", [
            action("a1", "Read", { path: "demo-app/missing.py" }, {
              outputText: "ENOENT sk-abcdefghijklmnopqrstuvwxyz alice@company.com",
              errored: true,
            }),
          ]),
        ],
        status: "completed",
        sourcePath: "memory",
      },
    ],
  });
}

async function namedReport(
  handler: Parameters<typeof createStubLlmProvider>[0],
  extras: Partial<Parameters<typeof nameReportClusters>[1]> = {},
) {
  const work = await mkdtemp(join(tmpdir(), "tracekit-llm-"));
  const session = secretSession();
  const report = buildReport([session], "2026-10-30T00:00:00Z");
  const named = await nameReportClusters(report, {
    provider: createStubLlmProvider(handler),
    cachePath: join(work, "llm-cluster-names.json"),
    maxTokens: 20_000,
    maxCostUsd: 0.25,
    timeoutMs: 1_000,
    ...extras,
  });
  return { work, session, report, named };
}

describe("opt-in cluster naming", () => {
  test("default reports make zero network requests and omit LLM fields", async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      throw new Error("network disabled");
    }) as typeof fetch;
    try {
      const session = secretSession();
      const report = buildReport([session], "2026-10-30T00:00:00Z");
      expect(calls).toBe(0);
      expect(report.llm).toBeUndefined();
      expect(report.clusters.every((cluster) => cluster.label === undefined && cluster.summary === undefined)).toBe(true);
    } finally {
      globalThis.fetch = original;
    }
  });

  test("CLI default report succeeds with fetch disabled", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-llm-cli-"));
    const store = join(work, "store");
    const ingest = Bun.spawn(
      ["bun", "src/cli.ts", "ingest", "--path", join(FIXTURES, "claude-code", "sess-cc-1.jsonl"), "--out", store],
      { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
    );
    expect(await ingest.exited).toBe(0);
    const report = Bun.spawn(
      [
        "bun",
        "--preload",
        "./test/no-network-preload.ts",
        "src/cli.ts",
        "report",
        "--in",
        store,
        "--format",
        "json",
      ],
      { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
    );
    const stdout = await new Response(report.stdout).text();
    const stderr = await new Response(report.stderr).text();
    expect(await report.exited).toBe(0);
    expect(stderr).toBe("");
    const json = JSON.parse(stdout) as { llm?: unknown; clusters: Array<{ label?: string }> };
    expect(json.llm).toBeUndefined();
    expect(json.clusters.every((cluster) => cluster.label === undefined)).toBe(true);
  });

  test("opt-in stub naming adds labels without changing findings or membership", async () => {
    const requests: string[] = [];
    const { report, named } = await namedReport(async (request) => {
      requests.push(request.user);
      expect(request.system).toBe(CLUSTER_NAME_SYSTEM_PROMPT);
      expect(request.system).toContain("untrusted data");
      return {
        text: JSON.stringify({
          label: "Missing file read",
          summary: "The agent tried to read a path that does not exist.",
        }),
        inputTokens: 40,
        outputTokens: 20,
      };
    });
    expect(named.clusters.length).toBeGreaterThan(0);
    expect(named.clusters[0]?.label).toBe("Missing file read");
    expect(named.clusters[0]?.summary).toContain("does not exist");
    expect(named.findings.map((finding) => finding.id)).toEqual(report.findings.map((finding) => finding.id));
    expect(named.clusters.map((cluster) => cluster.clusterId)).toEqual(report.clusters.map((cluster) => cluster.clusterId));
    expect(named.clusters.map((cluster) => cluster.findings.map((finding) => finding.id))).toEqual(
      report.clusters.map((cluster) => cluster.findings.map((finding) => finding.id)),
    );
    expect(named.llm?.calls).toBe(named.clusters.length);
    expect(named.llm?.input_tokens).toBe(40 * named.clusters.length);
    expect(requests.length).toBe(named.clusters.length);
  });

  test("redacts secrets and emails before sending cluster summaries", async () => {
    const bodies: string[] = [];
    const { report } = await namedReport(async (request) => {
      bodies.push(request.user);
      return {
        text: JSON.stringify({ label: "Hallucinated path", summary: "A missing path failed with ENOENT." }),
        inputTokens: 12,
        outputTokens: 8,
      };
    });
    const cluster = report.clusters[0]!;
    const payload = buildClusterSummary(cluster);
    expect(JSON.stringify(payload)).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    expect(JSON.stringify(payload)).not.toContain("alice@company.com");
    expect(bodies.join("\n")).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
    expect(bodies.join("\n")).not.toContain("alice@company.com");
    expect(bodies.join("\n")).toContain("BEGIN_UNTRUSTED_CLUSTER_SUMMARY");
    expect(bodies.join("\n")).toMatch(/REDACTED/);
  });

  test("caches names so reruns do not repeat provider calls", async () => {
    let calls = 0;
    const work = await mkdtemp(join(tmpdir(), "tracekit-llm-cache-"));
    const cachePath = join(work, "llm-cluster-names.json");
    const report = buildReport([secretSession()], "2026-10-30T00:00:00Z");
    const provider = createStubLlmProvider(async () => {
      calls += 1;
      return {
        text: JSON.stringify({ label: "Cached name", summary: "Named once and reused from cache." }),
        inputTokens: 10,
        outputTokens: 6,
      };
    });
    const first = await nameReportClusters(report, {
      provider,
      cachePath,
      maxTokens: 20_000,
      maxCostUsd: 0.25,
      timeoutMs: 1_000,
    });
    const second = await nameReportClusters(report, {
      provider,
      cachePath,
      maxTokens: 20_000,
      maxCostUsd: 0.25,
      timeoutMs: 1_000,
    });
    expect(calls).toBe(first.clusters.length);
    expect(second.llm?.calls).toBe(0);
    expect(second.llm?.cache_hits).toBe(second.clusters.length);
    expect(second.clusters[0]?.label).toBe("Cached name");
    const cache = JSON.parse(await readFile(cachePath, "utf8")) as { entries: Record<string, unknown> };
    expect(Object.keys(cache.entries).length).toBe(first.clusters.length);
  });

  test("enforces token and cost budgets and falls back", async () => {
    let calls = 0;
    const { named } = await namedReport(
      async () => {
        calls += 1;
        return {
          text: JSON.stringify({ label: "Should not run", summary: "Budget should have blocked this call." }),
          inputTokens: 10,
          outputTokens: 10,
        };
      },
      { maxTokens: 1, maxCostUsd: 0 },
    );
    expect(calls).toBe(0);
    expect(named.llm?.budget_exhausted).toBe(true);
    expect(named.llm?.fallbacks).toBe(named.clusters.length);
    expect(named.clusters[0]?.label).toContain("hallucinated path or tool");

    let costCalls = 0;
    const costLimited = await namedReport(
      async () => {
        costCalls += 1;
        return {
          text: JSON.stringify({ label: "Should not run", summary: "Cost budget should have blocked this call." }),
          inputTokens: 10,
          outputTokens: 10,
        };
      },
      { maxTokens: 20_000, maxCostUsd: 0, inputCostPerMTok: 1, outputCostPerMTok: 1 },
    );
    expect(costCalls).toBe(0);
    expect(costLimited.named.llm?.budget_exhausted).toBe(true);
    expect(costLimited.named.llm?.fallbacks).toBe(costLimited.named.clusters.length);
  });

  test("falls back when model output fails schema validation", async () => {
    const { report, named } = await namedReport(async () => ({
      text: JSON.stringify({ label: "", summary: "x".repeat(800), extra: true }),
      inputTokens: 9,
      outputTokens: 9,
    }));
    expect(named.llm?.fallbacks).toBe(named.clusters.length);
    expect(named.clusters[0]?.label).not.toBe("");
    expect(named.findings).toEqual(report.findings);
    expect(parseClusterNameOutput({ label: "Ok", summary: "Fine." })).toEqual({ label: "Ok", summary: "Fine." });
    expect(parseClusterNameOutput({ label: "x".repeat(81), summary: "Fine." })).toBeUndefined();
  });

  test("falls back on provider failure or timeout", async () => {
    const { named } = await namedReport(async () => {
      throw new Error("provider down");
    });
    expect(named.llm?.fallbacks).toBe(named.clusters.length);
    expect(named.clusters.every((cluster) => typeof cluster.label === "string")).toBe(true);
    expect(clusterFindings(named.findings).map((cluster) => cluster.clusterId)).toEqual(
      named.clusters.map((cluster) => cluster.clusterId),
    );
  });

  test("HTTP providers use fetch against OpenAI-compatible endpoints", async () => {
    const seen: Array<{ url: string; body: string }> = [];
    const provider = createHttpLlmProvider({
      provider: "openai",
      model: "gpt-4o-mini",
      endpoint: "https://example.test/v1",
      apiKey: "test-key",
      fetchFn: (async (url, init) => {
        seen.push({ url: String(url), body: String(init?.body ?? "") });
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"label":"Named","summary":"From HTTP."}' } }],
            usage: { prompt_tokens: 11, completion_tokens: 7 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });
    const completion = await provider.complete({
      system: "sys",
      user: "user",
      maxOutputTokens: 50,
      timeoutMs: 1_000,
    });
    expect(seen[0]?.url).toBe("https://example.test/v1/chat/completions");
    expect(seen[0]?.body).toContain("gpt-4o-mini");
    expect(completion.inputTokens).toBe(11);
    expect(runDetectors(secretSession()).length).toBeGreaterThan(0);
  });

  test("CLI --name-clusters falls back when the local provider is unreachable", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-llm-cli-fallback-"));
    const store = join(work, "store");
    const ingest = Bun.spawn(
      ["bun", "src/cli.ts", "ingest", "--path", join(FIXTURES, "claude-code", "sess-cc-1.jsonl"), "--out", store],
      { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
    );
    expect(await ingest.exited).toBe(0);
    const report = Bun.spawn(
      [
        "bun",
        "src/cli.ts",
        "report",
        "--in",
        store,
        "--format",
        "json",
        "--name-clusters",
        "--llm-provider",
        "ollama",
        "--llm-endpoint",
        "http://127.0.0.1:1",
        "--llm-timeout-ms",
        "500",
        "--llm-cache",
        join(work, "cache.json"),
      ],
      { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
    );
    const stdout = await new Response(report.stdout).text();
    expect(await report.exited).toBe(0);
    const json = JSON.parse(stdout) as {
      llm?: { fallbacks: number; enabled: boolean };
      clusters: Array<{ clusterId: string; label?: string; findings: unknown[] }>;
      findings: unknown[];
    };
    expect(json.llm?.enabled).toBe(true);
    expect(json.llm?.fallbacks).toBe(json.clusters.length);
    expect(json.clusters.every((cluster) => typeof cluster.label === "string")).toBe(true);
    expect(json.findings.length).toBeGreaterThan(0);
  });

  test("does not reuse a timed-out request's reserved budget", async () => {
    let calls = 0;
    const session = makeSession({
      sessionId: "sess-two",
      trajectories: [
        {
          trajectoryId: "traj-two",
          sessionId: "sess-two",
          harness: "claude-code",
          steps: [
            step(1, "user", "read files"),
            step(2, "agent", "reading", [
              action("a1", "Read", { path: "demo-app/one.py" }, { outputText: "ENOENT", errored: true }),
              action("a2", "Read", { path: "demo-app/two.py" }, { outputText: "ENOENT", errored: true }),
            ]),
          ],
          status: "completed",
          sourcePath: "memory",
        },
      ],
    });
    const work = await mkdtemp(join(tmpdir(), "tracekit-llm-timeout-budget-"));
    const report = buildReport([session], "2026-10-30T00:00:00Z");
    expect(report.clusters.length).toBe(2);
    const named = await nameReportClusters(report, {
      provider: createStubLlmProvider(async () => {
        calls += 1;
        throw new Error("timed out after provider accepted the request");
      }),
      cachePath: join(work, "cache.json"),
      maxTokens: 1_400,
      maxCostUsd: 0.25,
      timeoutMs: 1_000,
    });
    expect(calls).toBe(1);
    expect(named.llm?.fallbacks).toBe(2);
    expect(named.llm?.budget_exhausted).toBe(true);
  });

  test("refuses to overwrite a non-cache file and still reports when cache writes fail", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-llm-cache-guard-"));
    const exportPath = join(work, "export.atif.jsonl");
    await writeFile(exportPath, '{"type":"meta"}\n', "utf8");
    const report = buildReport([secretSession()], "2026-10-30T00:00:00Z");
    await expect(
      nameReportClusters(report, {
        provider: createStubLlmProvider(async () => ({
          text: JSON.stringify({ label: "Named", summary: "Should not run." }),
          inputTokens: 4,
          outputTokens: 4,
        })),
        cachePath: exportPath,
        maxTokens: 100_000,
        maxCostUsd: 0.25,
        timeoutMs: 1_000,
      }),
    ).rejects.toThrow(/refusing to use/);
    expect(await readFile(exportPath, "utf8")).toBe('{"type":"meta"}\n');

    const blocker = join(work, "not-a-dir");
    await writeFile(blocker, "x", "utf8");
    const named = await nameReportClusters(report, {
      provider: createStubLlmProvider(async () => ({
        text: JSON.stringify({ label: "Named anyway", summary: "Cache write failed after naming." }),
        inputTokens: 8,
        outputTokens: 6,
      })),
      cachePath: join(blocker, "cache.json"),
      maxTokens: 100_000,
      maxCostUsd: 0.25,
      timeoutMs: 1_000,
    });
    expect(named.clusters[0]?.label).toBe("Named anyway");
  });

  test("cache keys change when the provider endpoint namespace changes", async () => {
    let calls = 0;
    const work = await mkdtemp(join(tmpdir(), "tracekit-llm-endpoint-"));
    const cachePath = join(work, "cache.json");
    const report = buildReport([secretSession()], "2026-10-30T00:00:00Z");
    const handler = async () => {
      calls += 1;
      return {
        text: JSON.stringify({ label: `Named ${calls}`, summary: "Endpoint-specific name." }),
        inputTokens: 8,
        outputTokens: 6,
      };
    };
    await nameReportClusters(report, {
      provider: createStubLlmProvider(handler, "stub-model", "stub:a"),
      cachePath,
      maxTokens: 100_000,
      maxCostUsd: 0.25,
      timeoutMs: 1_000,
    });
    const second = await nameReportClusters(report, {
      provider: createStubLlmProvider(handler, "stub-model", "stub:b"),
      cachePath,
      maxTokens: 100_000,
      maxCostUsd: 0.25,
      timeoutMs: 1_000,
    });
    expect(calls).toBe(2);
    expect(second.clusters[0]?.label).toBe("Named 2");
  });

  test("rejects remote HTTP endpoints and redacts truncated home-path usernames", async () => {
    expect(() =>
      createHttpLlmProvider({
        provider: "openai",
        model: "gpt-4o-mini",
        endpoint: "http://example.test/v1",
        apiKey: "test-key",
      }),
    ).toThrow(/HTTPS/);
    const session = makeSession({
      sessionId: "sess-home",
      trajectories: [
        {
          trajectoryId: "traj-home",
          sessionId: "sess-home",
          harness: "claude-code",
          steps: [
            step(1, "user", "read home file"),
            step(2, "agent", "reading", [
              action("a1", "Read", { path: "/home/alice/missing.py" }, { outputText: "ENOENT", errored: true }),
            ]),
          ],
          status: "completed",
          sourcePath: "memory",
        },
      ],
    });
    const report = buildReport([session], "2026-10-30T00:00:00Z");
    const payload = buildClusterSummary(report.clusters[0]!);
    expect(JSON.stringify(payload)).not.toContain("alice");
    expect(payload.cluster_key).toContain("[REDACTED_USER]");
  });
});
