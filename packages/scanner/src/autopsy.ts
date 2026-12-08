import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  type AutopsyDeduction,
  type AutopsyGrade,
  type AutopsyPillarId,
  type AutopsyPillarScore,
  type AutopsyReport,
  AutopsyReportSchema,
  type Diagnostic,
  KANON_PATHS,
  type KanonConfig,
  KanonConfigSchema,
  normalizeSurfaceArchetype,
  type SurfaceArchetype,
} from "@kanon-ui/core";
import { glob } from "tinyglobby";
import { discoverProjectConfig } from "./config-discovery.js";
import { scanRepository } from "./index.js";

interface PillarDefinition {
  id: AutopsyPillarId;
  label: string;
  weight: number;
  decayLambda: number;
  ruleWeights: Readonly<Record<string, number>>;
}

const PILLAR_DEFINITIONS: readonly PillarDefinition[] = [
  {
    id: "surface-physics",
    label: "Surface Physics",
    weight: 0.25,
    decayLambda: 0.35,
    ruleWeights: {
      "kanon/surface-topology-mismatch": 3.5,
      "kanon/shell-tamper": 3.5,
    },
  },
  {
    id: "token-elevation",
    label: "Token & Elevation",
    weight: 0.2,
    decayLambda: 0.28,
    ruleWeights: {
      "kanon/undefined-token": 2.5,
      "kanon/undefined-utility": 2.0,
      "kanon/token-drift": 2.0,
      "kanon/missing-css-entry": 2.5,
      "kanon/dark-mode-asymmetry": 1.5,
      "kanon/dark-shadow-elevation": 1.2,
      "kanon/repeated-arbitrary-value": 1.0,
    },
  },
  {
    id: "structural-hygiene",
    label: "Structural Hygiene",
    weight: 0.2,
    decayLambda: 0.3,
    ruleWeights: {
      "kanon/nested-card-entropy": 2.2,
      "kanon/shadow-ui": 1.6,
      "kanon/primitive-api-mismatch": 2.5,
      "kanon/unused-primitive": 0.6,
      "kanon/god-view": 0.8,
      "kanon/invalid-ignore": 0.8,
    },
  },
  {
    id: "typographic-spatial",
    label: "Typographic & Spatial",
    weight: 0.2,
    decayLambda: 0.32,
    ruleWeights: {
      "kanon/slop-cliche": 2.8,
      "kanon/typographic-entropy": 1.8,
      "kanon/missing-tabular-nums": 1.4,
      "kanon/optical-radius-mismatch": 0.7,
    },
  },
  {
    id: "interaction-honesty",
    label: "Interaction Honesty",
    weight: 0.15,
    decayLambda: 0.35,
    ruleWeights: {
      "kanon/facade-control": 2.6,
      "kanon/state-soup": 1.0,
      "kanon/broken-asset": 2.5,
    },
  },
];

function computeGrade(fidelityScore: number): AutopsyGrade {
  if (fidelityScore >= 93) return "S";
  if (fidelityScore >= 85) return "A";
  if (fidelityScore >= 72) return "B";
  if (fidelityScore >= 58) return "C";
  if (fidelityScore >= 40) return "D";
  return "F";
}

function gradeVerdict(grade: AutopsyGrade): string {
  switch (grade) {
    case "S":
      return "Canonical Craft — Native surface physics, perceptual token harmony, zero AI slop.";
    case "A":
      return "Production Grade — Disciplined design system with minor cosmetic advisories.";
    case "B":
      return "Functional UI — Mostly coherent, localized entropy or missing tabular/dark polish.";
    case "C":
      return "Drifting VibeCode — Visible AI shortcuts, mixed typography, or shadow primitives.";
    case "D":
      return "Heavy AI Slop — Landing-page leaks, Box-in-Box card nesting, cliche gradients, or dead controls.";
    case "F":
      return "Uncontrolled Slop Collapse — Severe platform mismatch, hallucinated tokens, and structural chaos.";
  }
}

/**
 * Infers the most accurate SurfaceArchetype when `.kanon/config.json` does not explicitly set one.
 */
export function inferRepositorySurface(
  cwd: string,
  rootDir: string,
  scannedFilePaths: readonly string[],
): SurfaceArchetype {
  const pkgPaths = [path.resolve(cwd, "package.json"), path.resolve(rootDir, "package.json")];
  const allDeps = new Set<string>();
  for (const pkgPath of pkgPaths) {
    if (!existsSync(pkgPath)) {
      continue;
    }
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      for (const name of Object.keys(pkg.dependencies ?? {})) {
        allDeps.add(name);
      }
      for (const name of Object.keys(pkg.devDependencies ?? {})) {
        allDeps.add(name);
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  const depList = [...allDeps];
  if (
    allDeps.has("electron") ||
    depList.some((d) => d.startsWith("@tauri-apps/")) ||
    allDeps.has("neutralinojs")
  ) {
    return "desktop-app";
  }

  if (
    depList.some((d) => d.startsWith("@capacitor/")) ||
    allDeps.has("@ionic/react") ||
    allDeps.has("expo")
  ) {
    return "mobile-app";
  }

  if (
    allDeps.has("@tanstack/react-table") ||
    allDeps.has("recharts") ||
    allDeps.has("cmdk") ||
    scannedFilePaths.some((f) =>
      /(?:dashboard|workspace|sidebar|settings|inbox|kanban|editor|console|admin)/i.test(f),
    )
  ) {
    return "dense-workspace";
  }

  return "editorial-web";
}

function hasExplicitConfiguredSurface(configPath: string): boolean {
  if (!existsSync(configPath)) {
    return false;
  }
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    return typeof raw["surface"] === "string" && raw["surface"].trim().length > 0;
  } catch {
    return false;
  }
}

function countDiagnosticOccurrences(diag: Diagnostic): number {
  if (diag.items && diag.items.length > 0) {
    return diag.items.length;
  }
  if (diag.locations && diag.locations.length > 0) {
    return diag.locations.length;
  }
  return 1;
}

export interface RunAutopsyOptions {
  config?: KanonConfig | undefined;
  surfaceOverride?: SurfaceArchetype | undefined;
}

/**
 * Runs a single-pass, zero-write, deterministic Design Fidelity & AI Slop Autopsy across any
 * frontend repository without redundant full scans.
 */
export async function runAutopsy(cwd: string, options?: RunAutopsyOptions): Promise<AutopsyReport> {
  const start = performance.now();
  const absCwd = path.resolve(cwd);
  const configPath = path.resolve(absCwd, KANON_PATHS.config);
  const explicitSurfaceConfigured = hasExplicitConfiguredSurface(configPath);
  const discovered = options?.config ? { config: options.config } : discoverProjectConfig(absCwd);
  const rootDir = path.resolve(absCwd, discovered.config.root);

  let effectiveSurface: SurfaceArchetype;
  if (options?.surfaceOverride) {
    effectiveSurface = options.surfaceOverride;
  } else if (explicitSurfaceConfigured) {
    effectiveSurface = normalizeSurfaceArchetype(discovered.config.surface);
  } else {
    // Cheap file-list glob (no AST/CSS parsing) so autopsy executes only a single full repository scan
    const candidateFiles = existsSync(rootDir)
      ? await glob(discovered.config.include, {
          cwd: rootDir,
          followSymbolicLinks: false,
          ignore: discovered.config.exclude,
        })
      : [];
    effectiveSurface = inferRepositorySurface(absCwd, rootDir, candidateFiles);
  }

  const effectiveConfig: KanonConfig = KanonConfigSchema.parse({
    ...discovered.config,
    surface: effectiveSurface,
  });

  const scan = await scanRepository(absCwd, effectiveConfig);
  const uiFilesCount = Math.max(
    1,
    scan.inventory.files.filter((f) => /\.(?:tsx|jsx|astro|vue|svelte)$/.test(f.file)).length,
  );
  const normDenom = Math.pow(uiFilesCount, 0.65);

  const detectedLandingPageLeak = scan.diagnostics.some(
    (d) =>
      d.ruleId === "kanon/surface-topology-mismatch" &&
      (d.fingerprint.endsWith("::hero-leak") || d.fingerprint.endsWith("::marketing-footer-leak")),
  );

  const pillars: AutopsyPillarScore[] = PILLAR_DEFINITIONS.map((def) => {
    let weightedSum = 0;
    const byRule = new Map<string, { count: number; weighted: number; sampleMessage: string }>();

    for (const diag of scan.diagnostics) {
      const ruleWeight = def.ruleWeights[diag.ruleId];
      if (ruleWeight === undefined) {
        continue;
      }
      const occ = countDiagnosticOccurrences(diag);
      const effectiveRuleWeight =
        diag.ruleId === "kanon/surface-topology-mismatch" &&
        diag.fingerprint.endsWith("::hero-leak")
          ? 4.0
          : ruleWeight;
      const contrib = effectiveRuleWeight * occ;
      weightedSum += contrib;
      const existing = byRule.get(diag.ruleId);
      if (existing) {
        existing.count += occ;
        existing.weighted += contrib;
      } else {
        byRule.set(diag.ruleId, {
          count: occ,
          weighted: contrib,
          sampleMessage: diag.message,
        });
      }
    }

    const density = weightedSum / normDenom;
    const score = Math.max(
      0,
      Math.min(100, Math.round(100 * Math.exp(-def.decayLambda * density))),
    );
    const totalPointsLost = 100 - score;

    const deductions: AutopsyDeduction[] = [...byRule.entries()]
      .toSorted((a, b) => b[1].weighted - a[1].weighted || a[0].localeCompare(b[0]))
      .map(([ruleId, info]) => ({
        ruleId,
        count: info.count,
        pointsLost:
          weightedSum > 0
            ? Math.round(totalPointsLost * (info.weighted / weightedSum) * 10) / 10
            : 0,
        headline: info.sampleMessage,
      }));

    return {
      id: def.id,
      label: def.label,
      weight: def.weight,
      score,
      deductions,
    };
  });

  const fidelityScore = Math.max(
    0,
    Math.min(100, Math.round(pillars.reduce((acc, p) => acc + p.weight * p.score, 0))),
  );
  const slopIndexPercent = 100 - fidelityScore;
  const grade = computeGrade(fidelityScore);

  const severityRank: Record<string, number> = { error: 3, warn: 2, advisory: 1 };
  const topFindings: Diagnostic[] = scan.diagnostics
    .toSorted(
      (a, b) =>
        (severityRank[b.severity] ?? 0) - (severityRank[a.severity] ?? 0) ||
        countDiagnosticOccurrences(b) - countDiagnosticOccurrences(a) ||
        a.file.localeCompare(b.file) ||
        a.line - b.line,
    )
    .slice(0, 10);

  const durationMs = Math.round((performance.now() - start) * 10) / 10;

  return AutopsyReportSchema.parse({
    schemaVersion: 1,
    scannedAt: new Date().toISOString(),
    durationMs,
    inferredSurface: effectiveSurface,
    detectedLandingPageLeak,
    fidelityScore,
    slopIndexPercent,
    grade,
    verdict: gradeVerdict(grade),
    pillars,
    topFindings,
    recommendedCommand: `npx kanon-ui equip --surface ${effectiveSurface}`,
  });
}

function renderProgressBar(score: number, width = 16): string {
  const filled = Math.max(0, Math.min(width, Math.round((score / 100) * width)));
  return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

function totalPillarHits(pillar: AutopsyPillarScore): number {
  return pillar.deductions.reduce((sum, d) => sum + d.count, 0);
}

function sanitizeTerminalText(raw: string): string {
  // Strip ANSI CSI sequences and control characters (CR/LF/tabs/C0) so repo paths cannot corrupt terminal framing
  const esc = String.fromCharCode(0x1b);
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === esc && raw[i + 1] === "[") {
      let j = i + 2;
      while (j < raw.length && !/[a-zA-Z]/.test(raw[j] ?? "")) {
        j += 1;
      }
      i = j;
      continue;
    }
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      out += " ";
    } else {
      out += raw[i];
    }
  }
  return out;
}

/**
 * Renders a crisp 72-column Unicode box scorecard for terminal output.
 */
export function renderAutopsyTerminalCard(report: AutopsyReport): string {
  const innerWidth = 68;
  const padLine = (text: string): string => {
    const clean = sanitizeTerminalText(text);
    const clipped = clean.length > innerWidth ? `${clean.slice(0, innerWidth - 1)}…` : clean;
    return `│ ${clipped.padEnd(innerWidth, " ")} │`;
  };
  const divider = `├${"─".repeat(innerWidth + 2)}┤`;

  const lines: string[] = [
    `┌${"─".repeat(innerWidth + 2)}┐`,
    padLine(
      `KANON AUTOPSY // Surface: ${report.inferredSurface} (${report.durationMs}ms)${report.detectedLandingPageLeak ? " [HERO LEAK]" : ""}`,
    ),
    divider,
    padLine(
      `DESIGN FIDELITY: ${String(report.fidelityScore).padStart(3, " ")}/100   [GRADE ${report.grade}]   AI SLOP INDEX: ${report.slopIndexPercent}%`,
    ),
    padLine(report.verdict),
    divider,
  ];

  for (const p of report.pillars) {
    const bar = renderProgressBar(p.score, 16);
    const label = p.label.padEnd(22, " ");
    const scoreText = `${String(p.score).padStart(3, " ")}/100`;
    const count = totalPillarHits(p);
    const hits = `${count} hit${count === 1 ? "" : "s"}`;
    lines.push(padLine(`${label} ${bar}  ${scoreText}  (${hits})`));
  }

  if (report.topFindings.length > 0) {
    lines.push(divider, padLine("TOP SLOP & TOPOLOGY HOTSPOTS:"));
    for (const h of report.topFindings.slice(0, 5)) {
      const tag = h.ruleId.replace(/^kanon\//, "");
      lines.push(padLine(`• [${h.severity.toUpperCase()}] ${tag} @ ${h.file}:${h.line}`));
    }
  }

  lines.push(
    divider,
    padLine(`CURE IN 1 COMMAND: ${report.recommendedCommand}`),
    `└${"─".repeat(innerWidth + 2)}┘`,
  );

  return `${lines.join("\n")}\n`;
}

function escapeMarkdownInline(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "\\`")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeMarkdownCodeSpan(raw: string): string {
  return raw.replace(/[\r\n`]+/g, " ").replace(/\|/g, "\\|");
}

/**
 * Renders an escaped GitHub PR / README Markdown summary table for `kanon autopsy --markdown`.
 */
export function renderAutopsyMarkdown(report: AutopsyReport): string {
  const lines: string[] = [
    `## Kanon Design Autopsy — Grade **${report.grade}** (${report.fidelityScore}/100 Fidelity · ${report.slopIndexPercent}% AI Slop Index)`,
    "",
    `- **Inferred Surface**: \`${escapeMarkdownCodeSpan(report.inferredSurface)}\``,
    `- **Verdict**: ${escapeMarkdownInline(report.verdict)}`,
    `- **Landing-Page Leak Detected**: ${report.detectedLandingPageLeak ? "Yes" : "No"}`,
    "",
    "| Pillar | Weight | Score | Findings | Top Triggered Rules |",
    "| :--- | ---: | ---: | ---: | :--- |",
  ];

  for (const p of report.pillars) {
    const count = totalPillarHits(p);
    const rules =
      p.deductions.length > 0
        ? p.deductions
            .slice(0, 3)
            .map((d) => `\`${escapeMarkdownCodeSpan(d.ruleId)}\``)
            .join(", ")
        : "_Clean_";
    lines.push(
      `| **${escapeMarkdownInline(p.label)}** | ${Math.round(p.weight * 100)}% | **${p.score}/100** | ${count} | ${rules} |`,
    );
  }

  if (report.topFindings.length > 0) {
    lines.push("", "### Top Hotspots", "");
    for (const h of report.topFindings.slice(0, 5)) {
      lines.push(
        `- **[${h.severity.toUpperCase()}] \`${escapeMarkdownCodeSpan(h.ruleId)}\`** (\`${escapeMarkdownCodeSpan(h.file)}:${h.line}\`): ${escapeMarkdownInline(h.message)}`,
      );
    }
  }

  lines.push("", `> Cure command: \`${escapeMarkdownCodeSpan(report.recommendedCommand)}\``, "");
  return lines.join("\n");
}

function stripIllegalXmlControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    const isIllegal =
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f);
    if (!isIllegal) {
      out += raw[i];
    }
  }
  return out;
}

function escapeXml(raw: string): string {
  return stripIllegalXmlControlChars(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function gradeAccentHex(grade: AutopsyGrade): string {
  switch (grade) {
    case "S":
    case "A":
      return "#10b981";
    case "B":
      return "#3b82f6";
    case "C":
      return "#f59e0b";
    case "D":
    case "F":
      return "#ef4444";
  }
}

/**
 * Renders a zero-dependency, XSS-safe 680x380 SVG diagnostic card for PRs and social sharing.
 */
export function renderAutopsySvg(report: AutopsyReport): string {
  const svgNs = "http://www.w3.org/2000/svg";
  const accent = gradeAccentHex(report.grade);
  const rawVerdict =
    report.verdict.length > 82 ? `${report.verdict.slice(0, 81)}…` : report.verdict;
  const subtitle = escapeXml(rawVerdict);
  const surfaceText = escapeXml(report.inferredSurface.toUpperCase());
  const cureText = escapeXml(report.recommendedCommand);

  const pillarRows = report.pillars
    .map((p, idx) => {
      const y = 162 + idx * 34;
      const barWidth = Math.max(4, Math.round((p.score / 100) * 250));
      const barColor = p.score >= 85 ? "#10b981" : p.score >= 65 ? "#f59e0b" : "#ef4444";
      const count = totalPillarHits(p);
      return [
        `  <text x="32" y="${y}" fill="#d4d4d8" font-size="13" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(p.label)}</text>`,
        `  <rect x="230" y="${y - 11}" width="250" height="10" rx="5" fill="#27272a" />`,
        `  <rect x="230" y="${y - 11}" width="${barWidth}" height="10" rx="5" fill="${barColor}" />`,
        `  <text x="500" y="${y}" fill="#fafafa" font-size="13" font-weight="600" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${p.score}/100</text>`,
        `  <text x="575" y="${y}" fill="#71717a" font-size="12" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${count} hits</text>`,
      ].join("\n");
    })
    .join("\n");

  return [
    `<svg xmlns="${svgNs}" width="680" height="380" viewBox="0 0 680 380" role="img" aria-label="Kanon Design Autopsy Scorecard">`,
    `  <rect width="680" height="380" rx="14" fill="#09090b" stroke="#27272a" stroke-width="2" />`,
    `  <text x="32" y="40" fill="#a1a1aa" font-size="12" letter-spacing="1.5" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">KANON DESIGN AUTOPSY // SURFACE: ${surfaceText}</text>`,
    `  <text x="32" y="86" fill="#fafafa" font-size="38" font-weight="700" font-family="system-ui, -apple-system, sans-serif">${report.fidelityScore}<tspan font-size="18" fill="#71717a">/100 Fidelity</tspan></text>`,
    `  <text x="310" y="86" fill="${accent}" font-size="24" font-weight="700" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">AI Slop: ${report.slopIndexPercent}%</text>`,
    `  <rect x="556" y="34" width="92" height="68" rx="10" fill="#18181b" stroke="${accent}" stroke-width="2" />`,
    `  <text x="602" y="79" text-anchor="middle" fill="${accent}" font-size="34" font-weight="800" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(report.grade)}</text>`,
    `  <text x="32" y="116" fill="#a1a1aa" font-size="12.5" font-family="system-ui, -apple-system, sans-serif">${subtitle}</text>`,
    `  <line x1="32" y1="134" x2="648" y2="134" stroke="#27272a" stroke-width="1" />`,
    pillarRows,
    `  <line x1="32" y1="332" x2="648" y2="332" stroke="#27272a" stroke-width="1" />`,
    `  <text x="32" y="357" fill="#a1a1aa" font-size="12" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">Cure: <tspan fill="#fafafa">${cureText}</tspan></text>`,
    `</svg>`,
    "",
  ].join("\n");
}
