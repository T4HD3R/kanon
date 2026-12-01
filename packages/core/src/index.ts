import { z } from "zod";

export const KANON_DIR = ".kanon" as const;
export const CHECK_REPORT_SCHEMA_VERSION = 1 as const;

export const KANON_PATHS = {
  dir: KANON_DIR,
  config: `${KANON_DIR}/config.json`,
  baseline: `${KANON_DIR}/baseline.json`,
  specsDir: `${KANON_DIR}/specs`,
  assets: `${KANON_DIR}/assets.json`,
  cacheDir: `${KANON_DIR}/.cache`,
  inventory: `${KANON_DIR}/.cache/inventory.json`,
  context: `${KANON_DIR}/.cache/context.md`,
  reportHtml: `${KANON_DIR}/.cache/report.html`,
  verifyDir: `${KANON_DIR}/.cache/verify`,
} as const;

export const KanonErrorCodeSchema = z.enum([
  "KANON_INVALID_CWD",
  "KANON_NO_SURFACE",
  "KANON_GIT_NOT_REPO",
  "KANON_GIT_BAD_REF",
  "KANON_CONFLICTING_FLAGS",
  "KANON_INVALID_CONFIG",
  "KANON_INVALID_BASELINE",
  "KANON_RUNTIME_ERROR",
]);
export type KanonErrorCode = z.infer<typeof KanonErrorCodeSchema>;

export class KanonError extends Error {
  readonly code: KanonErrorCode;
  readonly hint?: string;

  constructor(
    code: KanonErrorCode,
    message: string,
    options?: { hint?: string | undefined; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "KanonError";
    this.code = code;
    if (options?.hint !== undefined) {
      this.hint = options.hint;
    }
  }
}

export const ErrorReportSchema = z.object({
  schemaVersion: z.literal(CHECK_REPORT_SCHEMA_VERSION),
  error: z.object({
    code: KanonErrorCodeSchema,
    message: z.string().min(1),
    hint: z.string().min(1).optional(),
  }),
});
export type ErrorReport = z.infer<typeof ErrorReportSchema>;

export const FailOnConditionSchema = z.enum(["error", "regression"]);
export type FailOnCondition = z.infer<typeof FailOnConditionSchema>;

export const RegressionInfoSchema = z.object({
  baselined: z.number().int().nonnegative(),
  current: z.number().int().nonnegative(),
  delta: z.number().int().positive(),
});
export type RegressionInfo = z.infer<typeof RegressionInfoSchema>;

export const SurfaceProfileSchema = z.enum(["marketing", "workspace", "admin", "mobile"]);
export type SurfaceProfile = z.infer<typeof SurfaceProfileSchema>;

export const DiagnosticSeveritySchema = z.enum(["advisory", "warn", "error"]);
export type DiagnosticSeverity = z.infer<typeof DiagnosticSeveritySchema>;

export const RuleSeveritySchema = z.enum(["off", "advisory", "warn", "error"]);
export type RuleSeverity = z.infer<typeof RuleSeveritySchema>;

export const RequiredViewStateSchema = z.enum([
  "idle",
  "loading",
  "empty",
  "error",
  "partial",
  "ready",
]);
export type RequiredViewState = z.infer<typeof RequiredViewStateSchema>;

export const TokenBlockKindSchema = z.enum([":root", "@theme", "@theme inline"]);
export type TokenBlockKind = z.infer<typeof TokenBlockKindSchema>;

export const SourceLocationSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  endColumn: z.number().int().positive().optional(),
});
export type SourceLocation = z.infer<typeof SourceLocationSchema>;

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
]);
export type DiagnosticFix = z.infer<typeof DiagnosticFixSchema>;

export const ComponentsJsonSchema = z
  .object({
    tailwind: z
      .object({
        css: z.string().optional(),
      })
      .optional(),
    aliases: z
      .object({
        ui: z.string().optional(),
        components: z.string().optional(),
      })
      .optional(),
  })
  .loose();

export const TsconfigJsonSchema = z
  .object({
    extends: z.union([z.string(), z.array(z.string())]).optional(),
    compilerOptions: z
      .object({
        baseUrl: z.string().optional(),
        paths: z.record(z.string(), z.array(z.string())).optional(),
      })
      .optional(),
  })
  .loose();

const NonEmptyPathSchema = z.string().trim().min(1);
const RelativeConfigRootSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (val) => !val.startsWith("/") && !val.startsWith("\\") && !/^[a-zA-Z]:/.test(val),
    "config.root must be a relative path within the workspace",
  );

export const KanonConfigSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1).default(1),
  surface: SurfaceProfileSchema.default("workspace"),
  root: RelativeConfigRootSchema.default("."),
  uiDir: NonEmptyPathSchema.default("src/components/ui"),
  /** Additional import aliases pointing to uiDir (e.g. "@/components/ui", "@acme/ui"). */
  uiImportAliases: z.array(z.string()).default([]),
  cssEntry: NonEmptyPathSchema.default("src/styles/global.css"),
  /** Additional CSS entry files when tokens are split across unlinked stylesheets. */
  cssEntries: z.array(NonEmptyPathSchema).default([]),
  designDoc: NonEmptyPathSchema.default("DESIGN.md"),
  include: z.array(NonEmptyPathSchema).default(["src/**/*.{ts,tsx,js,jsx,astro}"]),
  exclude: z
    .array(z.string())
    .default([
      "**/*.test.*",
      "**/*.spec.*",
      "**/*.stories.*",
      "**/dist/**",
      "**/node_modules/**",
      "src/components/charts/**",
    ]),
  rules: z
    .object({
      tokenDrift: RuleSeveritySchema.default("error"),
      undefinedToken: RuleSeveritySchema.default("error"),
      undefinedUtility: RuleSeveritySchema.default("error"),
      missingCssEntry: RuleSeveritySchema.default("error"),
      brokenAsset: RuleSeveritySchema.default("error"),
      shadowUi: RuleSeveritySchema.default("warn"),
      unusedPrimitives: RuleSeveritySchema.default("warn"),
      repeatedArbitraryValues: RuleSeveritySchema.default("warn"),
      invalidIgnore: RuleSeveritySchema.default("warn"),
      arbitraryValueMinCount: z.number().int().min(2).default(5),
      godView: RuleSeveritySchema.default("advisory"),
      godViewMaxLines: z.number().int().positive().default(400),
      stateSoup: RuleSeveritySchema.default("advisory"),
      maxUseStatePerComponent: z.number().int().min(3).default(5),
    })
    .default({
      tokenDrift: "error",
      undefinedToken: "error",
      undefinedUtility: "error",
      missingCssEntry: "error",
      brokenAsset: "error",
      shadowUi: "warn",
      unusedPrimitives: "warn",
      repeatedArbitraryValues: "warn",
      invalidIgnore: "warn",
      arbitraryValueMinCount: 5,
      godView: "advisory",
      godViewMaxLines: 400,
      stateSoup: "advisory",
      maxUseStatePerComponent: 5,
    }),
  /** Additional custom property names/prefixes treated as defined externally (e.g. third-party libs). */
  knownExternalTokens: z.array(z.string()).default([]),
  /** Conditions that cause `kanon check` to exit with code 1. */
  failOn: z.array(FailOnConditionSchema).default(["error"]),
});
export type KanonConfig = z.infer<typeof KanonConfigSchema>;

export const ComponentReuseEntrySchema = z.object({
  region: z.string().min(1),
  action: z.enum(["reuse", "extend", "create"]),
  component: z.string().min(1),
  variants: z.array(z.string()).default([]),
  justification: z.string().optional(),
});
export type ComponentReuseEntry = z.infer<typeof ComponentReuseEntrySchema>;

export const StateSpecEntrySchema = z.object({
  state: RequiredViewStateSchema,
  primitive: z.string().min(1),
  behavior: z.string().min(1),
});
export type StateSpecEntry = z.infer<typeof StateSpecEntrySchema>;

export const UiSpecSchema = z.object({
  $schema: z.string().optional(),
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  surface: SurfaceProfileSchema,
  route: z.string().optional(),
  reuseMap: z.array(ComponentReuseEntrySchema).min(1),
  stateMatrix: z.array(StateSpecEntrySchema).min(1),
  edgeCases: z.array(z.string()).default([]),
});
export type UiSpec = z.infer<typeof UiSpecSchema>;

export const AssetRecordSchema = z.object({
  id: z.string().min(1),
  preset: z.string().min(1),
  path: z.string().min(1),
  purpose: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  format: z.enum(["webp", "avif", "png", "webm", "mp4", "riv", "json"]),
  anchorHash: z.string().min(1),
  createdAt: z.string().datetime(),
});
export type AssetRecord = z.infer<typeof AssetRecordSchema>;

export const AssetManifestSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1).default(1),
  assets: z.array(AssetRecordSchema).default([]),
});
export type AssetManifest = z.infer<typeof AssetManifestSchema>;

export const PrimitiveRecordSchema = z.object({
  name: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive().optional(),
  importSpecifier: z.string().min(1).optional(),
  exports: z.array(z.string()),
  variants: z.array(z.string()),
  usageCount: z.number().int().nonnegative(),
  importers: z.array(z.string()).optional(),
});
export type PrimitiveRecord = z.infer<typeof PrimitiveRecordSchema>;

export const CssTokenRecordSchema = z.object({
  name: z.string().min(1),
  file: z.string().min(1).optional(),
  line: z.number().int().positive(),
  lightValue: z.string().optional(),
  darkValue: z.string().optional(),
  themeMapped: z.boolean(),
});
export type CssTokenRecord = z.infer<typeof CssTokenRecordSchema>;

export const DocTokenRecordSchema = z.object({
  name: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive().optional(),
  lightValue: z.string().optional(),
  darkValue: z.string().optional(),
});
export type DocTokenRecord = z.infer<typeof DocTokenRecordSchema>;

export const TokenReferenceRecordSchema = z.object({
  token: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  endColumn: z.number().int().positive().optional(),
  lines: z.array(z.number().int().positive()),
  locations: z.array(SourceLocationSchema).optional(),
  count: z.number().int().positive(),
});
export type TokenReferenceRecord = z.infer<typeof TokenReferenceRecordSchema>;

export const TokenUtilityFileUsageSchema = z.object({
  file: z.string().min(1),
  count: z.number().int().positive(),
  utilities: z.array(z.string()),
  lines: z.array(z.number().int().positive()),
});
export type TokenUtilityFileUsage = z.infer<typeof TokenUtilityFileUsageSchema>;

export const TokenUtilityUsageRecordSchema = z.object({
  token: z.string().min(1),
  count: z.number().int().positive(),
  utilities: z.array(z.string()),
  files: z.array(TokenUtilityFileUsageSchema),
});
export type TokenUtilityUsageRecord = z.infer<typeof TokenUtilityUsageRecordSchema>;

export const UndefinedUtilityRecordSchema = z.object({
  utility: z.string().min(1),
  expectedToken: z.string().min(1),
  candidateTokens: z.array(z.string().min(1)).optional(),
  namespace: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  endColumn: z.number().int().positive().optional(),
  locations: z.array(SourceLocationSchema),
});
export type UndefinedUtilityRecord = z.infer<typeof UndefinedUtilityRecordSchema>;

export const InvalidIgnoreRecordSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  endColumn: z.number().int().positive().optional(),
  directive: z.string().min(1),
  reason: z.enum(["missing-reason", "missing-rule"]),
});
export type InvalidIgnoreRecord = z.infer<typeof InvalidIgnoreRecordSchema>;

export const RawTagHintSchema = z.enum(["toggle", "tab", "radio", "button"]);
export type RawTagHint = z.infer<typeof RawTagHintSchema>;

export const RawTagOccurrenceSchema = SourceLocationSchema.extend({
  hint: RawTagHintSchema.optional(),
});
export type RawTagOccurrence = z.infer<typeof RawTagOccurrenceSchema>;

export const CustomCssClassRecordSchema = z.object({
  className: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive().optional(),
  usageCount: z.number().int().nonnegative(),
  locations: z.array(SourceLocationSchema),
  matchedPrimitive: z.string().optional(),
});
export type CustomCssClassRecord = z.infer<typeof CustomCssClassRecordSchema>;

export const ArbitraryValueRecordSchema = z.object({
  value: z.string().min(1),
  count: z.number().int().positive(),
  files: z.array(z.string()),
  locations: z.array(SourceLocationSchema),
});
export type ArbitraryValueRecord = z.infer<typeof ArbitraryValueRecordSchema>;

export const ScannedFileRecordSchema = z.object({
  file: z.string().min(1),
  lines: z.number().int().nonnegative(),
  uiImports: z.array(z.string()),
  rawInteractiveTags: z.record(z.string(), z.number().int().nonnegative()),
  rawInteractiveTagLines: z.record(z.string(), z.array(z.number().int().positive())),
  rawInteractiveTagLocations: z.record(z.string(), z.array(RawTagOccurrenceSchema)).optional(),
  useStateCount: z.number().int().nonnegative(),
  firstUseStateLine: z.number().int().positive().optional(),
  firstUseStateColumn: z.number().int().positive().optional(),
  inlineStyleCount: z.number().int().nonnegative(),
});
export type ScannedFileRecord = z.infer<typeof ScannedFileRecordSchema>;

export const InventorySchema = z.object({
  version: z.literal(1),
  scannedAt: z.string().datetime(),
  root: z.string().min(1),
  durationMs: z.number().nonnegative(),
  cssEntry: z.string().optional(),
  cssFiles: z.array(z.string()).optional(),
  primaryTokenFile: z.string().min(1).optional(),
  primaryTokenBlock: TokenBlockKindSchema.optional(),
  designDoc: z.string().optional(),
  primitives: z.array(PrimitiveRecordSchema),
  cssTokens: z.array(CssTokenRecordSchema),
  docTokens: z.array(DocTokenRecordSchema),
  tokenReferences: z.array(TokenReferenceRecordSchema),
  tokenUtilityUsages: z.array(TokenUtilityUsageRecordSchema).optional(),
  undefinedUtilities: z.array(UndefinedUtilityRecordSchema).optional(),
  invalidIgnores: z.array(InvalidIgnoreRecordSchema).optional(),
  customCssClasses: z.array(CustomCssClassRecordSchema),
  arbitraryValues: z.array(ArbitraryValueRecordSchema),
  files: z.array(ScannedFileRecordSchema),
});
export type Inventory = z.infer<typeof InventorySchema>;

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
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://github.com/T4HD3R/kanon/blob/main/docs/report-schema.json",
    title: "Kanon Check Report & Error Envelope (schemaVersion 1)",
    description:
      "Machine-readable JSON output emitted by `kanon check --json` (CheckReport on exit 0/1, ErrorReport on exit 2).",
    ...generated,
  };
}
