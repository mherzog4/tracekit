import type { AtlasMetrics } from "./types";

const WIDTH = 960;
const HEIGHT = 520;
const MARGIN = { top: 72, right: 32, bottom: 96, left: 88 };
const COLORS = ["#1d4ed8", "#b45309", "#047857", "#7c3aed", "#be123c", "#0f766e", "#4338ca", "#a16207"];

export interface AtlasCharts {
  "shock-wasted-tokens.svg": string;
  "shock-wasted-cost.svg": string;
  "failure-modes-by-harness.svg": string;
}

export function renderAtlasCharts(metrics: AtlasMetrics): AtlasCharts {
  return {
    "shock-wasted-tokens.svg": barChart({
      title: "Wasted tokens by harness",
      subtitle: metrics.methodology.ranking_disclaimer,
      yLabel: "wasted tokens",
      bars: metrics.by_harness.map((bucket) => ({ label: bucket.key, value: bucket.wasted_tokens })),
      footnote: `Unknown-cost tokens are counted in this chart. Corpus ${metrics.corpus.sha256.slice(0, 12)}.`,
    }),
    "shock-wasted-cost.svg": barChart({
      title: "Known wasted USD by harness",
      subtitle: metrics.methodology.ranking_disclaimer,
      yLabel: "known USD",
      bars: metrics.by_harness.map((bucket) => ({ label: bucket.key, value: roundUsd(bucket.cost.known_usd) })),
      footnote: `Unknown cost is excluded from bar height and never treated as $0. Unknown tokens: ${metrics.totals.cost.unknown_tokens}.`,
      valueFormat: (value) => `$${value.toFixed(4)}`,
    }),
    "failure-modes-by-harness.svg": groupedChart(metrics),
  };
}

function barChart(options: {
  title: string;
  subtitle: string;
  yLabel: string;
  bars: Array<{ label: string; value: number }>;
  footnote: string;
  valueFormat?: (value: number) => string;
}): string {
  const plotW = WIDTH - MARGIN.left - MARGIN.right;
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const max = Math.max(1, ...options.bars.map((bar) => bar.value));
  const gap = 24;
  const barW = options.bars.length === 0 ? plotW : Math.max(24, (plotW - gap * (options.bars.length + 1)) / options.bars.length);
  const format = options.valueFormat ?? ((value: number) => String(value));
  const parts = [
    svgHeader(options.title, options.subtitle),
    `<text x="${MARGIN.left}" y="${MARGIN.top - 16}" font-size="12" fill="#334155">${escapeXml(options.yLabel)}</text>`,
    `<line x1="${MARGIN.left}" y1="${MARGIN.top}" x2="${MARGIN.left}" y2="${MARGIN.top + plotH}" stroke="#94a3b8"/>`,
    `<line x1="${MARGIN.left}" y1="${MARGIN.top + plotH}" x2="${MARGIN.left + plotW}" y2="${MARGIN.top + plotH}" stroke="#94a3b8"/>`,
  ];
  options.bars.forEach((bar, index) => {
    const x = MARGIN.left + gap + index * (barW + gap);
    const h = (bar.value / max) * plotH;
    const y = MARGIN.top + plotH - h;
    parts.push(`<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(barW)}" height="${fmt(h)}" fill="${COLORS[index % COLORS.length]}"/>`);
    parts.push(
      `<text x="${fmt(x + barW / 2)}" y="${fmt(y - 8)}" text-anchor="middle" font-size="12" fill="#0f172a">${escapeXml(format(bar.value))}</text>`,
    );
    parts.push(
      `<text x="${fmt(x + barW / 2)}" y="${MARGIN.top + plotH + 24}" text-anchor="middle" font-size="13" fill="#0f172a">${escapeXml(bar.label)}</text>`,
    );
  });
  parts.push(
    `<text x="${MARGIN.left}" y="${HEIGHT - 28}" font-size="11" fill="#475569">${escapeXml(options.footnote)}</text>`,
  );
  parts.push("</svg>\n");
  return parts.join("\n");
}

function groupedChart(metrics: AtlasMetrics): string {
  const plotW = WIDTH - MARGIN.left - MARGIN.right;
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const detectors = [...new Set(metrics.by_harness_and_mode.map((row) => row.detector))];
  const harnesses = metrics.by_harness.map((bucket) => bucket.key);
  const max = Math.max(1, ...metrics.by_harness_and_mode.map((row) => row.finding_count));
  const groupGap = 28;
  const innerGap = 4;
  const groupW = harnesses.length === 0 ? plotW : (plotW - groupGap * (harnesses.length + 1)) / harnesses.length;
  const barW = detectors.length === 0 ? groupW : Math.max(4, (groupW - innerGap * (detectors.length - 1)) / detectors.length);
  const parts = [
    svgHeader("Failure-mode findings by harness", metrics.methodology.ranking_disclaimer),
    `<text x="${MARGIN.left}" y="${MARGIN.top - 16}" font-size="12" fill="#334155">finding count</text>`,
    `<line x1="${MARGIN.left}" y1="${MARGIN.top}" x2="${MARGIN.left}" y2="${MARGIN.top + plotH}" stroke="#94a3b8"/>`,
    `<line x1="${MARGIN.left}" y1="${MARGIN.top + plotH}" x2="${MARGIN.left + plotW}" y2="${MARGIN.top + plotH}" stroke="#94a3b8"/>`,
  ];
  harnesses.forEach((harness, harnessIndex) => {
    const groupX = MARGIN.left + groupGap + harnessIndex * (groupW + groupGap);
    detectors.forEach((detector, detectorIndex) => {
      const row = metrics.by_harness_and_mode.find((item) => item.harness === harness && item.detector === detector);
      const value = row?.finding_count ?? 0;
      const h = (value / max) * plotH;
      const x = groupX + detectorIndex * (barW + innerGap);
      const y = MARGIN.top + plotH - h;
      parts.push(
        `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(barW)}" height="${fmt(h)}" fill="${COLORS[detectorIndex % COLORS.length]}"/>`,
      );
    });
    parts.push(
      `<text x="${fmt(groupX + groupW / 2)}" y="${MARGIN.top + plotH + 24}" text-anchor="middle" font-size="13" fill="#0f172a">${escapeXml(harness)}</text>`,
    );
  });
  detectors.forEach((detector, index) => {
    const x = MARGIN.left + index * 110;
    const y = HEIGHT - 52;
    parts.push(`<rect x="${x}" y="${y - 10}" width="10" height="10" fill="${COLORS[index % COLORS.length]}"/>`);
    parts.push(`<text x="${x + 14}" y="${y}" font-size="10" fill="#334155">${escapeXml(detector)}</text>`);
  });
  parts.push("</svg>\n");
  return parts.join("\n");
}

function svgHeader(title: string, subtitle: string): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img">`,
    `<rect width="100%" height="100%" fill="#f8fafc"/>`,
    `<text x="${MARGIN.left}" y="32" font-size="22" font-family="ui-sans-serif, system-ui, sans-serif" fill="#0f172a">${escapeXml(title)}</text>`,
    `<text x="${MARGIN.left}" y="54" font-size="11" font-family="ui-sans-serif, system-ui, sans-serif" fill="#475569">${escapeXml(clip(subtitle, 140))}</text>`,
  ].join("\n");
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function fmt(value: number): string {
  return value.toFixed(2);
}

function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}
