import type { Diagnostic, Inventory } from "@kanon-ui/core";
import type { BaselineDiff } from "./baseline.js";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface HtmlReportInput {
  inventory: Inventory;
  diagnostics: readonly Diagnostic[];
  baselineDiff?: BaselineDiff;
}

/**
 * Renders a self-contained, zero-dependency technical HTML report for team review or CI artifacts.
 */
export function renderHtmlReport(input: HtmlReportInput): string {
  const { inventory, diagnostics, baselineDiff } = input;
  const active = baselineDiff ? baselineDiff.active : [...diagnostics];
  const baselinedCount = baselineDiff ? baselineDiff.baselined.length : 0;
  const resolvedCount = baselineDiff ? baselineDiff.resolved.length : 0;

  const errCount = active.filter((d) => d.severity === "error").length;
  const warnCount = active.filter((d) => d.severity === "warn").length;
  const advCount = active.filter((d) => d.severity === "advisory").length;

  const usedPrims = inventory.primitives.filter((p) => p.usageCount > 0).length;
  const totalPrims = inventory.primitives.length;
  const reusePct = totalPrims > 0 ? Math.round((usedPrims / totalPrims) * 100) : 100;

  const rowsHtml = active
    .map((d) => {
      const fixCommand =
        d.fix && "command" in d.fix && typeof d.fix.command === "string"
          ? d.fix.command
          : undefined;
      const fixHtml = d.fix
        ? `<div class="fix"><strong>Fix (${escapeHtml(d.fix.kind)}):</strong> ${
            fixCommand ? `<code>${escapeHtml(fixCommand)}</code> — ` : ""
          }${escapeHtml(d.fix.summary)}</div>`
        : d.suggestion
          ? `<div class="suggestion">${escapeHtml(d.suggestion)}</div>`
          : "";

      const locationsHtml =
        d.locations && d.locations.length > 1
          ? `<details class="locs"><summary>All ${d.locations.length} location(s)</summary><ul>${d.locations
              .map((l) => `<li class="mono">${escapeHtml(`${l.file}:${l.line}`)}</li>`)
              .join("")}</ul></details>`
          : "";

      return `
      <tr data-severity="${escapeHtml(d.severity)}">
        <td><span class="badge badge-${escapeHtml(d.severity)}">${escapeHtml(d.severity.toUpperCase())}</span></td>
        <td class="mono">${escapeHtml(d.ruleId)}</td>
        <td class="mono file">${escapeHtml(`${d.file}:${d.line}`)}</td>
        <td>
          <div>${escapeHtml(d.message)}</div>
          ${fixHtml}
          ${locationsHtml}
        </td>
      </tr>`;
    })
    .join("");

  const emptyStateHtml =
    active.length === 0
      ? `<div class="empty">All active Kanon checks passed.${
          baselinedCount > 0 ? ` (${baselinedCount} frozen in baseline)` : ""
        }</div>`
      : `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Severity</th>
              <th>Rule</th>
              <th>Location</th>
              <th>Finding &amp; Actionable Fix</th>
            </tr>
          </thead>
          <tbody id="rows">${rowsHtml}</tbody>
        </table>
      </div>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Kanon Report — ${escapeHtml(inventory.root)}</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 256 256'%3E%3Crect width='256' height='256' rx='56' fill='%2309090B'/%3E%3Cg transform='translate(35.8,35.8) scale(0.72)'%3E%3Cpath fill='%23F25438' d='M16 92 H80 L132 40 H240 V84 H148 L96 136 H16 Z'/%3E%3Cpath fill='%23FAFAFA' d='M240 164 H176 L124 216 H16 V172 H108 L160 120 H240 Z'/%3E%3C/g%3E%3C/svg%3E" />
  <style>
    :root {
      color-scheme: light dark;
      --bg: #fafafa;
      --surface: #ffffff;
      --surface-subtle: #f4f4f5;
      --border: #e4e4e7;
      --text: #18181b;
      --brand: #d9381e;
      --muted: #52525b;
      --err: #dc2626;
      --err-bg: #fef2f2;
      --warn: #b45309;
      --warn-bg: #fffbeb;
      --adv: #1d4ed8;
      --adv-bg: #eff6ff;
      --ok: #15803d;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #09090b;
        --surface: #111114;
        --surface-subtle: #18181b;
        --border: #27272a;
        --text: #f4f4f5;
        --brand: #f25438;
        --muted: #a1a1aa;
        --err: #f87171;
        --err-bg: #450a0a;
        --warn: #fbbf24;
        --warn-bg: #451a03;
        --adv: #60a5fa;
        --adv-bg: #172554;
        --ok: #4ade80;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 2rem 1.5rem 4rem;
      background: var(--bg);
      color: var(--text);
      font: 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .wrap { max-width: 1120px; margin: 0 auto; }
    header { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 0.75rem; border-bottom: 1px solid var(--border); padding-bottom: 1rem; margin-bottom: 1.5rem; }
    .brand { display: flex; align-items: center; gap: 0.625rem; }
    .brand svg { width: 22px; height: 22px; flex-shrink: 0; }
    h1 { margin: 0; font-size: 1.25rem; font-weight: 650; letter-spacing: -0.02em; }
    .meta { color: var(--muted); font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 0.75rem; margin-bottom: 1.5rem; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 0.875rem 1rem; }
    .card-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .card-value { font-size: 1.5rem; font-weight: 700; margin-top: 0.25rem; font-variant-numeric: tabular-nums; }
    .card-sub { font-size: 12px; color: var(--muted); margin-top: 0.125rem; font-variant-numeric: tabular-nums; }
    .err { color: var(--err); }
    .warn { color: var(--warn); }
    .adv { color: var(--adv); }
    .ok { color: var(--ok); }
    .filters { display: flex; gap: 0.5rem; flex-wrap: wrap; margin-bottom: 1rem; }
    .filter-btn { background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 5px; padding: 0.35rem 0.75rem; font-size: 12px; cursor: pointer; font-weight: 500; }
    .filter-btn.active { border-color: var(--text); background: var(--surface-subtle); }
    .table-wrap { background: var(--surface); border: 1px solid var(--border); border-radius: 6px; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; text-align: left; }
    th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); background: var(--surface-subtle); padding: 0.625rem 0.875rem; border-bottom: 1px solid var(--border); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    td { padding: 0.75rem 0.875rem; border-bottom: 1px solid var(--border); vertical-align: top; }
    tr:last-child td { border-bottom: 0; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .file { color: var(--muted); white-space: nowrap; }
    .fix, .suggestion { color: var(--muted); font-size: 12px; margin-top: 0.3rem; }
    .fix code { background: var(--surface-subtle); border: 1px solid var(--border); border-radius: 3px; padding: 0.05rem 0.3rem; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text); }
    .locs { margin-top: 0.35rem; font-size: 12px; color: var(--muted); }
    .locs summary { cursor: pointer; user-select: none; }
    .locs ul { margin: 0.35rem 0 0; padding-left: 1.25rem; max-height: 180px; overflow-y: auto; }
    .badge { display: inline-block; padding: 0.125rem 0.45rem; border-radius: 4px; font-size: 11px; font-weight: 600; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .badge-error { background: var(--err-bg); color: var(--err); }
    .badge-warn { background: var(--warn-bg); color: var(--warn); }
    .badge-advisory { background: var(--adv-bg); color: var(--adv); }
    .empty { background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 2rem; text-align: center; color: var(--ok); font-weight: 500; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <div class="brand">
          <svg viewBox="0 0 256 256" aria-hidden="true">
            <path fill="var(--brand)" d="M28 96 H85 L133 48 H228 V88 H151 L103 136 H28 Z"/>
            <path fill="currentColor" d="M228 160 H171 L123 208 H28 V168 H105 L153 120 H228 Z"/>
          </svg>
          <h1>Kanon Design System Report</h1>
        </div>
        <div class="meta">${escapeHtml(inventory.root)}</div>
      </div>
      <div class="meta">${inventory.files.length} files · ${inventory.cssTokens.length} CSS tokens · ${inventory.durationMs}ms</div>
    </header>

    <section class="cards">
      <div class="card">
        <div class="card-label">Errors (CI Gate)</div>
        <div class="card-value ${errCount > 0 ? "err" : "ok"}">${errCount}</div>
        <div class="card-sub">Provable token drift &amp; undefined tokens</div>
      </div>
      <div class="card">
        <div class="card-label">Warnings</div>
        <div class="card-value ${warnCount > 0 ? "warn" : ""}">${warnCount}</div>
        <div class="card-sub">Shadow UI, unused primitives, arbitrary values</div>
      </div>
      <div class="card">
        <div class="card-label">Agent Advisories</div>
        <div class="card-value ${advCount > 0 ? "adv" : ""}">${advCount}</div>
        <div class="card-sub">Oversized views &amp; state complexity</div>
      </div>
      <div class="card">
        <div class="card-label">Primitive Reuse</div>
        <div class="card-value">${reusePct}%</div>
        <div class="card-sub">${usedPrims} / ${totalPrims} installed primitives used${
          baselineDiff ? ` · ${baselinedCount} baselined · ${resolvedCount} resolved` : ""
        }</div>
      </div>
    </section>

    ${
      active.length > 0
        ? `<div class="filters">
      <button class="filter-btn active" data-filter="all">All (${active.length})</button>
      <button class="filter-btn" data-filter="error">Errors (${errCount})</button>
      <button class="filter-btn" data-filter="warn">Warnings (${warnCount})</button>
      <button class="filter-btn" data-filter="advisory">Advisories (${advCount})</button>
    </div>`
        : ""
    }

    ${emptyStateHtml}
  </div>
  <script>
    const buttons = document.querySelectorAll('.filter-btn');
    const rows = document.querySelectorAll('#rows tr');
    for (const btn of buttons) {
      btn.addEventListener('click', () => {
        for (const b of buttons) b.classList.remove('active');
        btn.classList.add('active');
        const filter = btn.dataset.filter;
        for (const row of rows) {
          row.style.display = filter === 'all' || row.dataset.severity === filter ? '' : 'none';
        }
      });
    }
  </script>
</body>
</html>
`;
}
