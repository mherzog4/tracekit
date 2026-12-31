export const DASHBOARD_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function renderDashboardPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>TraceKit failure clusters</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #10141c;
      --panel: #171d29;
      --line: #2a3446;
      --text: #e7edf7;
      --muted: #93a0b5;
      --accent: #7cb7ff;
      --warn: #f0b45a;
      --bad: #ef7a7a;
      --ok: #7dcea0;
      --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      --sans: ui-sans-serif, system-ui, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--sans);
      background: var(--bg);
      color: var(--text);
    }
    header {
      padding: 16px 20px;
      border-bottom: 1px solid var(--line);
      display: flex;
      justify-content: space-between;
      gap: 16px;
      align-items: baseline;
    }
    h1 { font-size: 18px; margin: 0; }
    .muted { color: var(--muted); }
    main {
      display: grid;
      grid-template-columns: minmax(280px, 360px) 1fr;
      min-height: calc(100vh - 62px);
    }
    #clusters {
      border-right: 1px solid var(--line);
      overflow: auto;
    }
    .cluster {
      width: 100%;
      text-align: left;
      background: transparent;
      color: inherit;
      border: 0;
      border-bottom: 1px solid var(--line);
      padding: 12px 16px;
      cursor: pointer;
    }
    .cluster.active, .cluster:hover { background: var(--panel); }
    .cluster strong { display: block; }
    .meta { font-size: 12px; color: var(--muted); margin-top: 4px; }
    #detail { padding: 16px 20px; overflow: auto; }
    .toolbar { display: flex; gap: 8px; align-items: center; margin-bottom: 16px; }
    button.primary, button.ghost {
      border: 1px solid var(--line);
      background: var(--panel);
      color: var(--text);
      padding: 6px 10px;
      cursor: pointer;
    }
    button.primary { border-color: var(--accent); }
    h2 { font-size: 16px; margin: 0 0 8px; }
    h3 { font-size: 13px; margin: 18px 0 8px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    pre, .diff {
      font-family: var(--mono);
      font-size: 12px;
      background: var(--panel);
      border: 1px solid var(--line);
      padding: 10px;
      overflow: auto;
      white-space: pre-wrap;
    }
    .step { border: 1px solid var(--line); padding: 10px; margin-bottom: 8px; }
    .empty { padding: 24px; color: var(--muted); }
    .sev-high, .sev-critical { color: var(--bad); }
    .sev-medium { color: var(--warn); }
    .sev-low { color: var(--ok); }
    label.pick { display: flex; gap: 8px; align-items: flex-start; }
    @media (max-width: 800px) {
      main { grid-template-columns: 1fr; }
      #clusters { border-right: 0; border-bottom: 1px solid var(--line); max-height: 40vh; }
    }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>TraceKit failure clusters</h1>
      <div class="muted">Local diagnosis of edits, retries, and wasted tokens. Not a session viewer.</div>
    </div>
    <div class="muted" id="summary">Loading…</div>
  </header>
  <main>
    <section id="clusters"></section>
    <section id="detail"><div class="empty">Select a failure cluster to compare the edits and retries that explain it.</div></section>
  </main>
  <script>
    const state = { clusters: [], selected: null, checked: new Set() };
    const token = new URLSearchParams(location.search).get("token") || "";

    function $(id) { return document.getElementById(id); }

    function api(path) {
      const url = new URL(path, location.origin);
      if (token) url.searchParams.set("token", token);
      return url;
    }

    function money(value) {
      return "$" + Number(value || 0).toFixed(4);
    }

    async function loadClusters() {
      const response = await fetch(api("/api/clusters"));
      const data = await response.json();
      state.clusters = data.clusters || [];
      $("summary").textContent = data.cluster_count + " clusters · " + data.finding_count + " findings · redacted=" + data.redacted;
      renderList();
      if (state.clusters[0]) selectCluster(state.clusters[0].dashboardId);
    }

    function renderList() {
      const root = $("clusters");
      root.replaceChildren();
      if (state.clusters.length === 0) {
        root.innerHTML = '<div class="empty">No failure clusters in this store.</div>';
        return;
      }
      for (const cluster of state.clusters) {
        const button = document.createElement("button");
        button.className = "cluster" + (state.selected === cluster.dashboardId ? " active" : "");
        button.type = "button";
        const pick = document.createElement("label");
        pick.className = "pick";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = state.checked.has(cluster.dashboardId);
        box.addEventListener("click", (event) => event.stopPropagation());
        box.addEventListener("change", () => {
          if (box.checked) state.checked.add(cluster.dashboardId);
          else state.checked.delete(cluster.dashboardId);
        });
        const body = document.createElement("div");
        body.innerHTML = "<strong>" + escapeHtml(cluster.detector) + "</strong>"
          + "<div class='meta'><span class='sev-" + escapeHtml(cluster.severity) + "'>" + escapeHtml(cluster.severity) + "</span>"
          + " · rank " + cluster.rank
          + " · " + cluster.count + " findings"
          + " · " + cluster.waste.wasted_tokens + " tokens"
          + " · " + money(cluster.waste.cost.known_usd) + "</div>"
          + "<div class='meta'>" + escapeHtml(cluster.clusterKey) + "</div>";
        pick.append(box, body);
        button.append(pick);
        button.addEventListener("click", () => selectCluster(cluster.dashboardId));
        root.append(button);
      }
    }

    async function selectCluster(clusterId) {
      state.selected = clusterId;
      renderList();
      const detail = $("detail");
      detail.innerHTML = '<div class="empty">Loading cluster…</div>';
      const [clusterRes, diffRes] = await Promise.all([
        fetch(api("/api/cluster?id=" + encodeURIComponent(clusterId))),
        fetch(api("/api/cluster/diffs?id=" + encodeURIComponent(clusterId))),
      ]);
      const cluster = await clusterRes.json();
      const diffs = await diffRes.json();
      if (!clusterRes.ok) {
        detail.innerHTML = '<div class="empty">' + escapeHtml(cluster.error || "Cluster not found") + "</div>";
        return;
      }
      const steps = (cluster.explain_steps || []).map((step) => {
        const actions = (step.actions || []).map((action) => {
          const label = action.command || action.path || action.name;
          return "<div class='meta'>" + escapeHtml(action.name) + " · " + escapeHtml(label || "") + (action.errored ? " · failed" : "") + "</div>"
            + (action.output ? "<pre>" + escapeHtml(action.output) + "</pre>" : "");
        }).join("");
        return "<div class='step'><div class='meta'>" + escapeHtml(step.sessionId) + " / " + escapeHtml(step.trajectoryId)
          + " · step " + step.stepId + " · " + escapeHtml(step.source) + "</div>"
          + (step.text ? "<pre>" + escapeHtml(step.text) + "</pre>" : "")
          + actions + "</div>";
      }).join("");
      const diffHtml = (diffs.diffs || []).map((diff) => {
        return "<div class='meta'>" + escapeHtml(diff.kind) + " · " + escapeHtml(diff.path) + " · step " + diff.stepId + "</div>"
          + "<pre class='diff'>" + escapeHtml(diff.unified) + "</pre>";
      }).join("") || "<div class='empty'>No edit or command diffs for this cluster.</div>";
      detail.innerHTML = "<div class='toolbar'>"
        + "<button class='primary' id='export' type='button'>Export selected eval cases</button>"
        + "<span class='muted'>Uses the redacted tracekit.eval.v1 exporter.</span>"
        + "</div>"
        + "<h2>" + escapeHtml(cluster.cluster.detector) + "</h2>"
        + "<div class='meta'>" + escapeHtml(cluster.cluster.clusterKey) + " · " + cluster.cluster.count + " findings · "
        + cluster.cluster.waste.wasted_tokens + " wasted tokens · " + money(cluster.cluster.waste.cost.known_usd) + "</div>"
        + "<h3>Steps that explain this cluster</h3>" + (steps || "<div class='empty'>No steps recorded.</div>")
        + "<h3>Failing and thrashing diffs</h3>" + diffHtml
        + "<h3>Export</h3><pre id='export-out' class='muted'>Select clusters on the left, then export.</pre>";
      $("export").addEventListener("click", exportSelected);
    }

    async function exportSelected() {
      const ids = state.checked.size > 0 ? [...state.checked] : (state.selected ? [state.selected] : []);
      const response = await fetch(api("/api/export"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cluster_ids: ids }),
      });
      const data = await response.json();
      $("export-out").textContent = response.ok ? data.jsonl : (data.error || "Export failed");
    }

    function escapeHtml(value) {
      return String(value ?? "").replace(/[&<>"']/g, (char) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
      }[char]));
    }

    loadClusters().catch((error) => {
      $("summary").textContent = String(error);
    });
  </script>
</body>
</html>
`;
}
