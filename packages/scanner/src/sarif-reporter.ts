import path from "node:path";
import type { CheckReport, Diagnostic, DiagnosticSeverity } from "@kanon-ui/core";

function mapSarifLevel(severity: DiagnosticSeverity): "error" | "warning" | "note" {
  if (severity === "error") {
    return "error";
  }
  if (severity === "warn") {
    return "warning";
  }
  return "note";
}

export interface SarifRenderOptions {
  /** Enclosing Git/workspace root used to normalize monorepo URIs without `../` traversal. */
  repoRoot?: string;
}

interface SarifRegion {
  startLine: number;
  startColumn?: number;
  endLine?: number;
  endColumn?: number;
}

export interface SarifLog {
  $schema: string;
  version: "2.1.0";
  runs: Array<{
    tool: {
      driver: {
        name: string;
        version: string;
        informationUri: string;
        rules: Array<{
          id: string;
          shortDescription: { text: string };
        }>;
      };
    };
    results: Array<{
      ruleId: string;
      level: "error" | "warning" | "note";
      message: { text: string };
      partialFingerprints: {
        kanonFingerprint: string;
      };
      locations: Array<{
        physicalLocation: {
          artifactLocation: { uri: string };
          region: SarifRegion;
        };
      }>;
      relatedLocations?: Array<{
        id: number;
        physicalLocation: {
          artifactLocation: { uri: string };
          region: SarifRegion;
        };
        message: { text: string };
      }>;
      properties?: {
        fix?: Diagnostic["fix"];
        regression?: Diagnostic["regression"];
      };
    }>;
  }>;
}

const RULE_DESCRIPTIONS: Record<string, string> = {
  "kanon/token-drift":
    "Design document token definitions are out of sync with CSS source of truth.",
  "kanon/undefined-token": "Referenced CSS custom property is not defined in the design system.",
  "kanon/undefined-utility":
    "Tailwind v4 theme utility references a custom property not defined in @theme.",
  "kanon/missing-css-entry":
    "Configured CSS token entry file could not be found on disk, preventing token verification.",
  "kanon/broken-asset": "An asset declared in .kanon/assets.json is missing on disk.",
  "kanon/unused-primitive": "Installed UI primitive has no reachable imports in application code.",
  "kanon/shadow-ui": "Custom CSS classes or raw HTML tags bypass an installed UI primitive.",
  "kanon/repeated-arbitrary-value":
    "Repeated arbitrary Tailwind utility should be promoted to a semantic token.",
  "kanon/invalid-ignore": "Inline kanon-ignore directive is missing a mandatory reason after `--`.",
  "kanon/god-view": "UI component or view file exceeds the recommended line budget.",
  "kanon/state-soup":
    "Component declares many independent useState hooks without explicit state modeling.",
  "kanon/shell-tamper":
    "Locked Surface AppShell physics or required slots were modified without human unlock.",
  "kanon/surface-topology-mismatch":
    "Web marketing hero, footer, document-scroll root, or wide table violates target Surface physics.",
  "kanon/primitive-api-mismatch":
    "Component callsite passes incompatible Radix/Base UI composition prop or unknown variant literal.",
  "kanon/nested-card-entropy":
    "Bordered padded card nested inside an outer bordered card creates Box-in-Box visual clutter.",
  "kanon/slop-cliche":
    "Unprompted AI purple-indigo gradient, decorative blur orb, or Emoji chrome icon detected.",
  "kanon/typographic-entropy": "Single React component mixes more than 4 distinct font-size steps.",
  "kanon/missing-tabular-nums":
    "Numeric telemetry, table cell, or KPI counter lacks tabular-nums alignment.",
  "kanon/optical-radius-mismatch":
    "Nested child container border-radius is >= outer padded container border-radius.",
  "kanon/dark-mode-asymmetry":
    "Light surface or color token lacks a dark-mode counterpart in .dark or light-dark().",
  "kanon/dark-shadow-elevation":
    "Heavy drop-shadow used on non-floating panel without dark:shadow-none.",
  "kanon/facade-control":
    "Interactive control is wired to a no-op/console-only handler, placeholder href, or unwired action.",
};

function buildRegion(loc: {
  line: number;
  column?: number | undefined;
  endLine?: number | undefined;
  endColumn?: number | undefined;
}): SarifRegion {
  const startLine = Math.max(1, loc.line);
  const startColumn = Math.max(1, loc.column ?? 1);
  const region: SarifRegion = { startLine, startColumn };
  if (loc.endLine !== undefined && loc.endLine >= startLine) {
    region.endLine = loc.endLine;
    if (loc.endColumn !== undefined && (loc.endLine > startLine || loc.endColumn > startColumn)) {
      region.endColumn = loc.endColumn;
    }
  }
  return region;
}

function normalizeSarifUri(file: string, reportRoot: string, repoRoot?: string): string {
  const norm = file.replace(/\\/g, "/");
  if (!repoRoot) {
    return norm;
  }
  const abs = path.resolve(reportRoot, file);
  const rel = path.relative(path.resolve(repoRoot), abs).replace(/\\/g, "/");
  if (rel.length > 0 && rel !== ".." && !rel.startsWith("../") && !path.isAbsolute(rel)) {
    return rel;
  }
  return norm;
}

/**
 * Renders a CheckReport into SARIF 2.1.0 for GitHub Code Scanning, IDEs, and CI tools.
 */
export function renderSarifReport(report: CheckReport, options?: SarifRenderOptions): SarifLog {
  const ruleIds = [...new Set(report.diagnostics.map((d) => d.ruleId))].toSorted();
  const repoRoot = options?.repoRoot;

  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: report.tool.name,
            version: report.tool.version,
            informationUri: "https://github.com/T4HD3R/kanon",
            rules: ruleIds.map((id) => ({
              id,
              shortDescription: {
                text: RULE_DESCRIPTIONS[id] ?? id,
              },
            })),
          },
        },
        results: report.diagnostics.map((d) => {
          const primaryUri = normalizeSarifUri(d.file, report.root, repoRoot);
          const primaryLocation = {
            physicalLocation: {
              artifactLocation: { uri: primaryUri },
              region: buildRegion(d),
            },
          };

          const related =
            d.locations && d.locations.length > 0
              ? d.locations.map((loc, idx) => {
                  const locUri = normalizeSarifUri(loc.file, report.root, repoRoot);
                  return {
                    id: idx + 1,
                    physicalLocation: {
                      artifactLocation: { uri: locUri },
                      region: buildRegion(loc),
                    },
                    message: {
                      text: `Occurrence #${idx + 1} (${locUri}:${loc.line}:${loc.column ?? 1})`,
                    },
                  };
                })
              : undefined;

          const properties: { fix?: Diagnostic["fix"]; regression?: Diagnostic["regression"] } = {};
          if (d.fix) {
            properties.fix = d.fix;
          }
          if (d.regression) {
            properties.regression = d.regression;
          }

          return {
            ruleId: d.ruleId,
            level: mapSarifLevel(d.severity),
            message: { text: d.message },
            partialFingerprints: {
              kanonFingerprint: d.fingerprint,
            },
            locations: [primaryLocation],
            ...(related ? { relatedLocations: related } : {}),
            ...(Object.keys(properties).length > 0 ? { properties } : {}),
          };
        }),
      },
    ],
  };
}
