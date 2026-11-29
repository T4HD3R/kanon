import type { CheckReport, Diagnostic, DiagnosticSeverity } from "@kanon/core";

function mapSarifLevel(severity: DiagnosticSeverity): "error" | "warning" | "note" {
  if (severity === "error") {
    return "error";
  }
  if (severity === "warn") {
    return "warning";
  }
  return "note";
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
          region: { startLine: number; startColumn?: number };
        };
      }>;
      relatedLocations?: Array<{
        id: number;
        physicalLocation: {
          artifactLocation: { uri: string };
          region: { startLine: number; startColumn?: number };
        };
        message: { text: string };
      }>;
      properties?: {
        fix?: Diagnostic["fix"];
      };
    }>;
  }>;
}

const RULE_DESCRIPTIONS: Record<string, string> = {
  "kanon/token-drift":
    "Design document token definitions are out of sync with CSS source of truth.",
  "kanon/undefined-token": "Referenced CSS custom property is not defined in the design system.",
  "kanon/unused-primitive": "Installed UI primitive is unused in application code.",
  "kanon/shadow-ui": "Custom CSS classes or raw HTML tags bypass an installed UI primitive.",
  "kanon/repeated-arbitrary-value":
    "Repeated arbitrary Tailwind utility should be promoted to a semantic token.",
  "kanon/god-view": "UI component or view file exceeds the recommended line budget.",
  "kanon/state-soup":
    "Component declares many independent useState hooks without explicit state modeling.",
};

/**
 * Renders a CheckReport into SARIF 2.1.0 for GitHub Code Scanning, IDEs, and CI tools.
 */
export function renderSarifReport(report: CheckReport): SarifLog {
  const ruleIds = [...new Set(report.diagnostics.map((d) => d.ruleId))].toSorted();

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
          const primaryLocation = {
            physicalLocation: {
              artifactLocation: { uri: d.file },
              region: { startLine: d.line },
            },
          };

          const related =
            d.locations && d.locations.length > 0
              ? d.locations.map((loc, idx) => ({
                  id: idx + 1,
                  physicalLocation: {
                    artifactLocation: { uri: loc.file },
                    region: {
                      startLine: loc.line,
                      ...(loc.column !== undefined ? { startColumn: loc.column } : {}),
                    },
                  },
                  message: { text: `Occurrence #${idx + 1} (${loc.file}:${loc.line})` },
                }))
              : undefined;

          return {
            ruleId: d.ruleId,
            level: mapSarifLevel(d.severity),
            message: { text: d.message },
            partialFingerprints: {
              kanonFingerprint: d.fingerprint,
            },
            locations: [primaryLocation],
            ...(related ? { relatedLocations: related } : {}),
            ...(d.fix ? { properties: { fix: d.fix } } : {}),
          };
        }),
      },
    ],
  };
}
