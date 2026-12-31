import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { loadTracekitInput } from "../cli/input";
import { usageError } from "../cli/errors";
import type { Finding, NormalizedSession } from "../model/types";
import { redactValue } from "../redact/redact";
import { DEFAULT_PRICE_TABLE, type PriceTable } from "../report/prices";
import { buildDashboard, clusterDetail, findCluster, type DashboardSnapshot } from "./dashboard";
import { exportClustersAsEvalCases } from "./export";
import { DASHBOARD_CSP, renderDashboardPage } from "./page";

export const DEFAULT_UI_HOST = "127.0.0.1";
export const DEFAULT_UI_PORT = 8787;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const MAX_BODY_BYTES = 64 * 1024;

export interface UiServerOptions {
  input: string;
  host?: string;
  port?: number;
  redact?: boolean;
  open?: boolean;
  priceTable?: PriceTable;
}

export interface StartedUiServer {
  host: string;
  port: number;
  url: string;
  origin: string;
  token: string;
  redacted: boolean;
  close: () => Promise<void>;
}

interface LoadedDashboard {
  sessions: NormalizedSession[];
  findingsFor: (session: NormalizedSession) => Finding[];
  snapshot: DashboardSnapshot;
  redact: boolean;
  token: string;
}

export function assertLoopbackHost(host: string): string {
  const normalized = host.trim().toLowerCase();
  if (!LOOPBACK_HOSTS.has(normalized)) {
    throw usageError(`tracekit ui binds to localhost only; refused host ${host}`);
  }
  return normalized === "localhost" ? DEFAULT_UI_HOST : host.trim();
}

export async function startUiFromInput(options: UiServerOptions): Promise<StartedUiServer> {
  const host = assertLoopbackHost(options.host ?? DEFAULT_UI_HOST);
  const port = options.port ?? DEFAULT_UI_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw usageError("--port must be an integer between 0 and 65535");
  }
  const loaded = await loadTracekitInput(options.input);
  const table = options.priceTable ?? DEFAULT_PRICE_TABLE;
  const redact = options.redact !== false;
  const snapshot = buildDashboard(loaded.sessions, loaded.findingsFor, table);
  const started = await listenDashboard({
    host,
    port,
    dashboard: {
      sessions: loaded.sessions,
      findingsFor: loaded.findingsFor,
      snapshot,
      redact,
    },
  });
  if (options.open) openBrowser(started.url);
  return started;
}

export async function startUiServer(options: {
  sessions: NormalizedSession[];
  findingsFor: (session: NormalizedSession) => Finding[];
  host?: string;
  port?: number;
  redact?: boolean;
  priceTable?: PriceTable;
}): Promise<StartedUiServer> {
  const host = assertLoopbackHost(options.host ?? DEFAULT_UI_HOST);
  const snapshot = buildDashboard(options.sessions, options.findingsFor, options.priceTable ?? DEFAULT_PRICE_TABLE);
  return listenDashboard({
    host,
    port: options.port ?? 0,
    dashboard: {
      sessions: options.sessions,
      findingsFor: options.findingsFor,
      snapshot,
      redact: options.redact !== false,
    },
  });
}

async function listenDashboard(options: {
  host: string;
  port: number;
  dashboard: Omit<LoadedDashboard, "token">;
}): Promise<StartedUiServer> {
  const token = randomBytes(16).toString("hex");
  const dashboard = { ...options.dashboard, token };
  const server = createServer((req, res) => {
    void handleRequest(req, res, dashboard, options.host);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("UI server failed to bind a TCP port");
  }
  if (address.address !== "127.0.0.1" && address.address !== "::1") {
    server.close();
    throw new Error(`UI server bound to unexpected address ${address.address}`);
  }
  const origin = `http://${formatUrlHost(address.address)}:${address.port}`;
  return {
    host: address.address,
    port: address.port,
    origin,
    token,
    url: `${origin}/?token=${token}`,
    redacted: dashboard.redact,
    close: () => closeServer(server),
  };
}

export function formatUrlHost(host: string): string {
  const bare = host.replace(/^\[|\]$/g, "");
  return bare.includes(":") ? `[${bare}]` : bare;
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  dashboard: LoadedDashboard,
  boundHost: string,
): Promise<void> {
  try {
    if (!isAllowedHost(req.headers.host, boundHost)) {
      sendJson(res, 403, { error: "localhost requests only" });
      return;
    }
    const url = new URL(req.url ?? "/", `http://${formatUrlHost(boundHost)}`);
    if (!hasValidToken(req, url, dashboard.token)) {
      sendJson(res, 401, { error: "dashboard token required" });
      return;
    }
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      sendHtml(res, renderDashboardPage());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/health") {
      sendJson(res, 200, visible(dashboard, {
        ok: true,
        bind: boundHost,
        redacted: dashboard.redact,
        external_requests: false,
      }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/clusters") {
      sendJson(res, 200, visible(dashboard, {
        ok: true,
        redacted: dashboard.redact,
        ...dashboard.snapshot,
      }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/cluster") {
      const cluster = requireCluster(dashboard, url.searchParams.get("id"));
      sendJson(res, 200, visible(dashboard, { ok: true, redacted: dashboard.redact, ...clusterDetail(dashboard.sessions, cluster) }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/cluster/diffs") {
      const cluster = requireCluster(dashboard, url.searchParams.get("id"));
      const detail = clusterDetail(dashboard.sessions, cluster);
      sendJson(res, 200, visible(dashboard, {
        ok: true,
        redacted: dashboard.redact,
        clusterId: cluster.clusterId,
        diffs: detail.diffs,
      }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/export") {
      const body = await readJsonBody(req);
      const ids = Array.isArray(body.cluster_ids) ? body.cluster_ids.filter((id): id is string => typeof id === "string") : [];
      if (ids.length === 0) {
        sendJson(res, 400, { error: "export requires cluster_ids" });
        return;
      }
      const clusters = ids.map((id) => requireCluster(dashboard, id));
      const exported = exportClustersAsEvalCases(dashboard.sessions, clusters, dashboard.findingsFor, {
        redact: dashboard.redact,
      });
      sendJson(res, 200, {
        ok: true,
        schema_version: "tracekit.eval.v1",
        redacted: exported.redacted,
        cluster_ids: exported.cluster_ids,
        case_count: exported.case_count,
        jsonl: exported.jsonl,
      });
      return;
    }
    sendJson(res, 404, { error: "not found" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = /not found/i.test(message) ? 404 : /requires|invalid/i.test(message) ? 400 : 500;
    sendJson(res, status, { error: message });
  }
}

function requireCluster(dashboard: LoadedDashboard, clusterId: string | null) {
  if (!clusterId) throw new Error("cluster id is required");
  const cluster = findCluster(dashboard.snapshot, clusterId);
  if (!cluster) throw new Error(`cluster not found: ${clusterId}`);
  return cluster;
}

function visible<T>(dashboard: LoadedDashboard, value: T): T {
  return dashboard.redact ? redactValue(value) : value;
}

function hasValidToken(req: IncomingMessage, url: URL, expected: string): boolean {
  const header = req.headers["x-tracekit-token"];
  const provided = (typeof header === "string" && header) || url.searchParams.get("token") || "";
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function isAllowedHost(header: string | undefined, boundHost: string): boolean {
  if (!header) return false;
  const hostname = hostnameFromHeader(header);
  return hostname === boundHost || hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function hostnameFromHeader(header: string): string {
  if (header.startsWith("[")) {
    const end = header.indexOf("]");
    return (end >= 0 ? header.slice(1, end) : header).toLowerCase();
  }
  const colon = header.lastIndexOf(":");
  if (colon > -1 && header.indexOf(":") === colon) return header.slice(0, colon).toLowerCase();
  return header.toLowerCase();
}

function sendHtml(res: ServerResponse, html: string): void {
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": DASHBOARD_CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  });
  res.end(html);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-security-policy": DASHBOARD_CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  });
  res.end(`${JSON.stringify(body)}\n`);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error("request body is too large");
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("invalid JSON body");
  }
  return parsed as Record<string, unknown>;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function openBrowser(url: string): void {
  const platform = process.platform;
  const command = platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => {
      // Browser launch is best-effort; the printed URL is enough.
    });
    child.unref();
  } catch {
    // The printed URL is enough when a browser cannot be opened.
  }
}
