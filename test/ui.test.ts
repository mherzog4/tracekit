import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseClaudeCodeSession } from "../src/adapters/claude-code";
import { runDetectors } from "../src/detectors/index";
import { validateEvalJsonl } from "../src/export/schema";
import { scanJsonl } from "../src/redact/redact";
import { unifiedDiff } from "../src/ui/diff";
import { buildDashboard, clusterDetail, clusterDiffs } from "../src/ui/dashboard";
import { exportClustersAsEvalCases } from "../src/ui/export";
import { renderDashboardPage } from "../src/ui/page";
import { assertLoopbackHost, startUiFromInput, startUiServer, type StartedUiServer } from "../src/ui/server";
import { action, FIXTURES, makeSession, step } from "./helpers";

const SECRET = ["sk", "abcdefghijklmnopqrstuvwxyz"].join("-");

function authed(server: Pick<StartedUiServer, "url" | "token">, path: string): string {
  const url = new URL(path, server.url);
  url.searchParams.set("token", server.token);
  return url.toString();
}

async function runCli(
  args: string[],
  cwd: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", "src/cli.ts", ...args], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HOME: cwd },
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  return { code, stdout, stderr };
}

async function loadThrashSession() {
  const path = join(FIXTURES, "claude-code", "sess-cc-thrash.jsonl");
  return parseClaudeCodeSession({
    sessionPath: path,
    sessionText: await readFile(path, "utf8"),
  });
}

describe("failure-cluster dashboard", () => {
  test("unified diffs stay local and readable", () => {
    const diff = unifiedDiff("timeout = 1", "timeout = 8", "src/auth.ts");
    expect(diff).toContain("--- a/src/auth.ts");
    expect(diff).toContain("-timeout = 1");
    expect(diff).toContain("+timeout = 8");
  });

  test("ranks clusters by frequency and wasted tokens", async () => {
    const session = await loadThrashSession();
    const snapshot = buildDashboard([session], runDetectors);
    expect(snapshot.cluster_count).toBeGreaterThanOrEqual(2);
    expect(snapshot.clusters[0]?.rank).toBe(1);
    for (let i = 1; i < snapshot.clusters.length; i += 1) {
      const previous = snapshot.clusters[i - 1]!;
      const current = snapshot.clusters[i]!;
      expect(previous.count > current.count || previous.count === current.count).toBe(true);
      if (previous.count === current.count) {
        expect(previous.waste.wasted_tokens).toBeGreaterThanOrEqual(current.waste.wasted_tokens);
      }
    }
    const thrash = snapshot.clusters.find((cluster) => cluster.detector === "edit_thrash");
    expect(thrash).toBeDefined();
    const diffs = clusterDiffs([session], thrash!);
    expect(diffs.some((diff) => diff.kind === "edit" && diff.unified.includes("timeout"))).toBe(true);
    const detail = clusterDetail([session], thrash!);
    expect(detail.explain_steps.length).toBeGreaterThan(0);
    expect(detail.explain_steps.length).toBeLessThanOrEqual(8);
  });

  test("exports selected clusters as redacted tracekit.eval.v1 cases", async () => {
    const session = await loadThrashSession();
    const snapshot = buildDashboard([session], runDetectors);
    const selected = snapshot.clusters.filter((cluster) => cluster.detector === "edit_thrash");
    const exported = exportClustersAsEvalCases([session], selected, runDetectors);
    expect(exported.redacted).toBe(true);
    expect(exported.jsonl).toContain("tracekit.eval.v1");
    expect(exported.jsonl).not.toContain(SECRET);
    expect(exported.jsonl).not.toContain("/home/alice/");
    expect(validateEvalJsonl(exported.jsonl).ok).toBe(true);
    expect(scanJsonl(exported.jsonl)).toEqual([]);
    expect(exported.cases.every((row) => row.kind === "failure")).toBe(true);
    expect(exported.cases.every((row) => row.failure?.detector === "edit_thrash")).toBe(true);
  });

  test("dashboard HTML is self-contained and makes no external requests", () => {
    const html = renderDashboardPage();
    expect(html).toContain("TraceKit failure clusters");
    expect(html).toContain("Not a session viewer");
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/cdn\.|fonts\.google|unpkg|jsdelivr/i);
    expect(html).toContain('api("/api/clusters")');
    expect(html).toContain("dashboardId");
  });

  test("refuses non-loopback bind addresses", () => {
    expect(() => assertLoopbackHost("0.0.0.0")).toThrow(/localhost only/);
    expect(assertLoopbackHost("127.0.0.1")).toBe("127.0.0.1");
  });

  test("serves clusters, diffs, and redacted eval export on 127.0.0.1", async () => {
    const session = await loadThrashSession();
    const server = await startUiServer({
      sessions: [session],
      findingsFor: runDetectors,
      host: "127.0.0.1",
      port: 0,
    });
    try {
      expect(server.host).toBe("127.0.0.1");
      expect(server.url.startsWith("http://127.0.0.1:")).toBe(true);

      const denied = await fetch(`${server.origin}/api/health`);
      expect(denied.status).toBe(401);

      const page = await fetch(server.url);
      const html = await page.text();
      expect(page.status).toBe(200);
      expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(html).not.toMatch(/https?:\/\//i);

      const health = await fetch(authed(server, "/api/health")).then((response) => response.json());
      expect(health.bind).toBe("127.0.0.1");
      expect(health.external_requests).toBe(false);
      expect(health.redacted).toBe(true);

      const clusters = await fetch(authed(server, "/api/clusters")).then((response) => response.json());
      expect(clusters.cluster_count).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(clusters)).not.toContain(SECRET);
      expect(JSON.stringify(clusters)).not.toContain("/home/alice/");
      const thrash = clusters.clusters.find((cluster: { detector: string }) => cluster.detector === "edit_thrash");
      expect(thrash).toBeDefined();
      expect(thrash.dashboardId).toMatch(/^c\d+$/);

      const diffs = await fetch(authed(server, `/api/cluster/diffs?id=${encodeURIComponent(thrash.dashboardId)}`)).then(
        (response) => response.json(),
      );
      expect(diffs.diffs.length).toBeGreaterThan(0);
      expect(diffs.diffs.some((diff: { unified: string }) => diff.unified.includes("timeout"))).toBe(true);

      const detail = await fetch(authed(server, `/api/cluster?id=${encodeURIComponent(thrash.dashboardId)}`)).then(
        (response) => response.json(),
      );
      expect(detail.explain_steps.length).toBeGreaterThan(0);

      const exported = await fetch(authed(server, "/api/export"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cluster_ids: [thrash.dashboardId] }),
      }).then((response) => response.json());
      expect(exported.schema_version).toBe("tracekit.eval.v1");
      expect(exported.redacted).toBe(true);
      expect(exported.jsonl).toContain("tracekit.eval.v1");
      expect(exported.jsonl).not.toContain(SECRET);
      expect(validateEvalJsonl(exported.jsonl).ok).toBe(true);
    } finally {
      await server.close();
    }
  });

  test("CLI ui starts from fixture ingest and default commands do not start a server", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-ui-"));
    const store = join(work, "store");
    const ingest = await runCli(
      ["ingest", "--path", join(FIXTURES, "claude-code", "sess-cc-thrash.jsonl"), "--out", store],
      work,
    );
    expect(ingest.code).toBe(0);

    const help = await runCli(["--help"], work);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("ui");
    expect(help.stdout).not.toContain("failure-cluster dashboard");

    const report = await runCli(["report", "--in", store, "--format", "json"], work);
    expect(report.code).toBe(0);
    expect(JSON.parse(report.stdout).cluster_count).toBeGreaterThan(0);

    const uiHelp = await runCli(["ui", "--help"], work);
    expect(uiHelp.code).toBe(0);

    const started = await startUiFromInput({
      input: store,
      host: "127.0.0.1",
      port: 0,
      open: false,
    });
    try {
      expect(started.host).toBe("127.0.0.1");
      const clusters = await fetch(authed(started, "/api/clusters")).then((response) => response.json());
      expect(clusters.clusters.some((cluster: { detector: string }) => cluster.detector === "edit_thrash")).toBe(true);
    } finally {
      await started.close();
    }

    const source = await readFile(join(import.meta.dir, "..", "src", "cli", "commands.ts"), "utf8");
    expect(source).toContain('await import("../ui/server")');
    expect(source).not.toMatch(/from ["']\.\.\/ui\//);
  }, 20000);

  test("tracekit ui binds to localhost and prints a local URL", async () => {
    const work = await mkdtemp(join(tmpdir(), "tracekit-ui-cli-"));
    const store = join(work, "store");
    const ingest = await runCli(
      ["ingest", "--path", join(FIXTURES, "claude-code", "sess-cc-thrash.jsonl"), "--out", store],
      work,
    );
    expect(ingest.code).toBe(0);

    const proc = Bun.spawn(
      ["bun", "src/cli.ts", "ui", "--in", store, "--port", "0", "--no-open", "--json"],
      {
        cwd: join(import.meta.dir, ".."),
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, HOME: work },
      },
    );
    try {
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      let stdout = "";
      const started = Date.now();
      while (!stdout.includes("\n") && Date.now() - started < 10000) {
        const chunk = await reader.read();
        if (chunk.done) break;
        stdout += decoder.decode(chunk.value, { stream: true });
      }
      const info = JSON.parse(stdout.trim().split("\n")[0] ?? "{}") as {
        ok?: boolean;
        host?: string;
        url?: string;
        redacted?: boolean;
      };
      expect(info.ok).toBe(true);
      expect(info.host).toBe("127.0.0.1");
      expect(info.redacted).toBe(true);
      expect(info.url?.startsWith("http://127.0.0.1:")).toBe(true);
      expect(info.url).toContain("token=");
      const health = await fetch(authed({ url: info.url!, token: new URL(info.url!).searchParams.get("token") ?? "" }, "/api/health")).then(
        (response) => response.json(),
      );
      expect(health.bind).toBe("127.0.0.1");
    } finally {
      proc.kill();
      await proc.exited;
    }
  }, 20000);

  test("redacted cluster navigation uses opaque dashboard ids", async () => {
    const session = makeSession({
      sessionId: "sess-home",
      sourcePath: "memory",
      steps: [
        step(1, "user", "run tests in /home/alice/project"),
        step(2, "agent", "retry", [
          action("a1", "Bash", { command: "pytest /home/alice/project/test_auth.py" }, { errored: true, canonicalType: "shell_command" }),
        ]),
        step(3, "agent", "retry", [
          action("a2", "Bash", { command: "pytest /home/alice/project/test_auth.py" }, { errored: true, canonicalType: "shell_command" }),
        ]),
        step(4, "agent", "retry", [
          action("a3", "Bash", { command: "pytest /home/alice/project/test_auth.py" }, { errored: true, canonicalType: "shell_command" }),
        ]),
      ],
    });
    const server = await startUiServer({ sessions: [session], findingsFor: runDetectors, port: 0 });
    try {
      const clusters = await fetch(authed(server, "/api/clusters")).then((response) => response.json());
      const retry = clusters.clusters.find((cluster: { detector: string }) => cluster.detector === "shell_retry_loop");
      expect(retry).toBeDefined();
      expect(retry.clusterId).toContain("[REDACTED_USER]");
      expect(retry.clusterId).not.toContain("/home/alice/");
      const detail = await fetch(authed(server, `/api/cluster?id=${encodeURIComponent(retry.dashboardId)}`));
      expect(detail.status).toBe(200);
      const broken = await fetch(authed(server, `/api/cluster?id=${encodeURIComponent(retry.clusterId)}`));
      expect(broken.status).toBe(404);
    } finally {
      await server.close();
    }
  });

  test("edit diffs keep baselines on the same path", () => {
    const session = makeSession({
      sourcePath: "memory",
      steps: [
        step(1, "user", "write files"),
        step(2, "agent", "write a", [
          action("w1", "Write", { path: "a.ts", content: "alpha\n" }, { canonicalType: "file_write" }),
        ]),
        step(3, "agent", "write b", [
          action("w2", "Write", { path: "b.ts", content: "beta\n" }, { canonicalType: "file_write" }),
        ]),
      ],
    });
    const snapshot = buildDashboard([session], runDetectors);
    const skip = snapshot.clusters.find((cluster) => cluster.detector === "verification_skip");
    expect(skip).toBeDefined();
    const diffs = clusterDiffs([session], skip!);
    const second = diffs.find((diff) => diff.path === "b.ts");
    expect(second?.unified).toContain("+beta");
    expect(second?.unified).not.toContain("-alpha");
  });

  test("redacted .env diffs hide assignment values", async () => {
    const session = makeSession({
      sourcePath: "memory",
      steps: [
        step(1, "user", "update env"),
        step(2, "agent", "edit", [
          action(
            "e1",
            "Edit",
            { path: ".env", old_string: "HOST=db.internal\nPORT=5432\n", new_string: "HOST=db.internal\nPORT=5433\n" },
            { canonicalType: "file_write" },
          ),
        ]),
        step(3, "agent", "edit", [
          action(
            "e2",
            "Edit",
            { path: ".env", old_string: "HOST=db.internal\nPORT=5433\n", new_string: "HOST=db.internal\nPORT=5432\n" },
            { canonicalType: "file_write" },
          ),
        ]),
        step(4, "agent", "edit", [
          action(
            "e3",
            "Edit",
            { path: ".env", old_string: "HOST=db.internal\nPORT=5432\n", new_string: "HOST=db.internal\nPORT=5433\n" },
            { canonicalType: "file_write" },
          ),
        ]),
      ],
    });
    const server = await startUiServer({ sessions: [session], findingsFor: runDetectors, port: 0 });
    try {
      const clusters = await fetch(authed(server, "/api/clusters")).then((response) => response.json());
      const cluster = clusters.clusters[0];
      expect(cluster).toBeDefined();
      const diffs = await fetch(authed(server, `/api/cluster/diffs?id=${encodeURIComponent(cluster.dashboardId)}`)).then(
        (response) => response.json(),
      );
      expect(JSON.stringify(diffs)).not.toContain("db.internal");
      expect(JSON.stringify(diffs)).not.toContain("5432");
    } finally {
      await server.close();
    }
  });

  test("cluster eval export keeps unselected sibling failures out of recovery checks", () => {
    const session = makeSession({
      sessionId: "sess-fork",
      sourcePath: "memory",
      trajectories: [
        {
          trajectoryId: "traj-fail",
          sessionId: "sess-fork",
          harness: "claude-code",
          status: "completed",
          sourcePath: "memory",
          steps: [
            step(1, "user", "write greeting"),
            step(2, "agent", "edit", [
              action("e1", "Edit", { path: "greeting.txt", old_string: "hello", new_string: "hola" }, { canonicalType: "file_write" }),
            ]),
            step(3, "agent", "edit", [
              action("e2", "Edit", { path: "greeting.txt", old_string: "hola", new_string: "hallo" }, { canonicalType: "file_write" }),
            ]),
            step(4, "agent", "edit", [
              action("e3", "Edit", { path: "greeting.txt", old_string: "hallo", new_string: "hello" }, { canonicalType: "file_write" }),
            ]),
          ],
        },
        {
          trajectoryId: "traj-sibling",
          sessionId: "sess-fork",
          harness: "claude-code",
          status: "completed",
          sourcePath: "memory",
          parentTrajectoryId: "traj-fail",
          parentReason: "fork",
          steps: [
            step(1, "user", "write greeting"),
            step(2, "agent", "write", [
              action("w1", "Write", { path: "secret.txt", content: "sibling-only\n" }, { canonicalType: "file_write" }),
            ]),
          ],
        },
      ],
    });
    const snapshot = buildDashboard([session], runDetectors);
    const thrash = snapshot.clusters.filter((cluster) => cluster.detector === "edit_thrash");
    expect(thrash.length).toBeGreaterThan(0);
    const exported = exportClustersAsEvalCases([session], thrash, runDetectors, { redact: false });
    expect(exported.jsonl).not.toContain("sibling-only");
    expect(exported.cases.every((row) => row.failure?.detector === "edit_thrash")).toBe(true);
  });

  test("serves the dashboard on IPv6 loopback", async () => {
    const session = await loadThrashSession();
    let server: StartedUiServer;
    try {
      server = await startUiServer({
        sessions: [session],
        findingsFor: runDetectors,
        host: "::1",
        port: 0,
      });
    } catch (error) {
      if (String(error).includes("EADDRNOTAVAIL") || String(error).includes("EAFNOSUPPORT")) return;
      throw error;
    }
    try {
      expect(server.host).toBe("::1");
      expect(server.url.startsWith("http://[::1]:")).toBe(true);
      const health = await fetch(authed(server, "/api/health")).then((response) => response.json());
      expect(health.ok).toBe(true);
      expect(health.bind).toBe("::1");
    } finally {
      await server.close();
    }
  });
});
