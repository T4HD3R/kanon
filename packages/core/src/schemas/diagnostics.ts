import { z } from "zod";
import { ErrorReportSchema } from "../errors.js";
import { CHECK_REPORT_SCHEMA_VERSION, KANON_SCHEMA_ID_PREFIX } from "../paths.js";
import { DiagnosticSeveritySchema, TokenBlockKindSchema } from "./config.js";

export const SourceLocationSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  endColumn: z.number().int().positive().optional(),
});
export type SourceLocation = z.infer<typeof SourceLocationSchema>;

export const RegressionInfoSchema = z.object({
  baselined: z.number().int().nonnegative(),
  current: z.number().int().nonnegative(),
  delta: z.number().int().positive(),
});
export type RegressionInfo = z.infer<typeof RegressionInfoSchema>;

export const DiagnosticFixImportSchema = z.object({
  source: z.string().min(1),
  named: z.array(z.string().min(1)).min(1),
});
export type DiagnosticFixImport = z.infer<typeof DiagnosticFixImportSchema>;

export const DiagnosticFixSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("run-command"),
    summary: z.string().min(1),
    command: z.string().min(1),
  }),
  z.object({
    kind: z.literal("define-token"),
    summary: z.string().min(1),
    target: z.string().min(1),
    file: z.string().min(1).optional(),
    block: TokenBlockKindSchema.optional(),
    candidates: z.array(z.string().min(1)),
  }),
  z.object({
    kind: z.literal("replace"),
    summary: z.string().min(1),
    target: z.string().min(1),
    /** Literal replacement token without whitespace prose. */
    replacement: z.string().regex(/^\S+$/),
  }),
  z.object({
    kind: z.literal("add-import-and-replace"),
    summary: z.string().min(1),
    target: z.string().min(1),
    /** Literal replacement tag or identifier without whitespace prose. */
    replacement: z.string().regex(/^\S+$/),
    import: DiagnosticFixImportSchema,
  }),
  z.object({
    kind: z.literal("review"),
    summary: z.string().min(1),
    target: z.string().min(1),
    importers: z.array(z.string()),
    import: DiagnosticFixImportSchema.optional(),
  }),
  z.object({
    kind: z.literal("refactor"),
    summary: z.string().min(1),
    target: z.string().min(1).optional(),
    command: z.string().min(1).optional(),
    file: z.string().min(1).optional(),
    block: TokenBlockKindSchema.optional(),
  }),
  z.object({
    kind: z.literal("wrap-in-shell"),
    summary: z.string().min(1),
    shellId: z.string().min(1),
    import: DiagnosticFixImportSchema,
    requiredSlots: z.array(z.string().min(1)),
  }),
  z.object({
    kind: z.literal("unwrap-container"),
    summary: z.string().min(1),
    outerLine: z.number().int().positive(),
    innerLine: z.number().int().positive(),
    recommendedSeparator: z.enum(["hairline-border-b", "surface-luminance-step", "spacing-gap"]),
  }),
]);
export type DiagnosticFix = z.infer<typeof DiagnosticFixSchema>;

export const DiagnosticSchema = z.object({
  ruleId: z.string().min(1),
  severity: DiagnosticSeveritySchema,
  file: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  endColumn: z.number().int().positive().optional(),
  /** Stable identifier used for baseline freezing across line-number shifts. */
  fingerprint: z.string().min(1),
  message: z.string().min(1),
  /** Structured sub-items for merged diagnostics (e.g. drifted token names) so baselines detect newly added items. */
  items: z.array(z.string()).optional(),
  /** Full list of affected locations (e.g. all occurrences for repeated arbitrary values or merged drift). */
  locations: z.array(SourceLocationSchema).optional(),
  /** Subset of `locations` newly introduced beyond the frozen baseline watermark. */
  newLocations: z.array(SourceLocationSchema).optional(),
  /** Watermark regression metadata populated when an existing baseline entry regresses. */
  regression: RegressionInfoSchema.optional(),
  /** Machine-actionable remediation guidance for AI coding agents. */
  fix: DiagnosticFixSchema.optional(),
  /** @deprecated Use `fix.summary` instead. */
  suggestion: z.string().optional(),
});
export type Diagnostic = z.infer<typeof DiagnosticSchema>;

export const BaselineEntrySchema = z.object({
  fingerprint: z.string().min(1),
  ruleId: z.string().min(1),
  file: z.string().min(1),
  severity: DiagnosticSeveritySchema,
  /** High-water occurrence count for count-based rules; exceeding it flags a new regression. */
  count: z.number().int().positive().optional(),
  /** Line-insensitive occurrence keys for pinpointing `newLocations` on count regressions. */
  locationKeys: z.array(z.string()).optional(),
  /** Exact frozen sub-items for merged rules (e.g. token-drift); any unlisted item flags a new regression. */
  items: z.array(z.string()).optional(),
});
export type BaselineEntry = z.infer<typeof BaselineEntrySchema>;

export const BaselineSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1).default(1),
  updatedAt: z.string().datetime(),
  entries: z.array(BaselineEntrySchema).default([]),
});
export type Baseline = z.infer<typeof BaselineSchema>;

export const CheckReportSchema = z.object({
  schemaVersion: z.literal(CHECK_REPORT_SCHEMA_VERSION),
  tool: z.object({
    name: z.literal("kanon"),
    version: z.string().min(1),
  }),
  root: z.string().min(1),
  durationMs: z.number().nonnegative(),
  summary: z.object({
    files: z.number().int().nonnegative(),
    primitivesUsed: z.number().int().nonnegative(),
    primitivesTotal: z.number().int().nonnegative(),
    cssTokens: z.number().int().nonnegative(),
    errors: z.number().int().nonnegative(),
    warnings: z.number().int().nonnegative(),
    advisories: z.number().int().nonnegative(),
    baselined: z.number().int().nonnegative().optional(),
    resolved: z.number().int().nonnegative().optional(),
    regressions: z.number().int().nonnegative().optional(),
  }),
  diagnostics: z.array(DiagnosticSchema),
});
export type CheckReport = z.infer<typeof CheckReportSchema>;

export const ReportEnvelopeSchema = z.union([CheckReportSchema, ErrorReportSchema]);
export type ReportEnvelope = z.infer<typeof ReportEnvelopeSchema>;

/**
 * Generates the Draft 2020-12 JSON Schema for `kanon check --json` outputs
 * (CheckReport on exit 0/1, ErrorReport on exit 2).
 */
export function generateReportJsonSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(ReportEnvelopeSchema, {
    target: "draft-2020-12",
  }) as Record<string, unknown>;
  return {
    ...generated,
    $id: `${KANON_SCHEMA_ID_PREFIX}/report-schema.json`,
    title: "Kanon Check Report & Error Envelope (schemaVersion 1)",
    description:
      "Machine-readable JSON output emitted by `kanon check --json` (CheckReport on exit 0/1, ErrorReport on exit 2).",
  };
}
