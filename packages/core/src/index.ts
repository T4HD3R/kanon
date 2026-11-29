import { z } from "zod";

export const KANON_DIR = ".kanon" as const;

export const KANON_PATHS = {
  dir: KANON_DIR,
  config: `${KANON_DIR}/config.json`,
  baseline: `${KANON_DIR}/baseline.json`,
  tokens: `${KANON_DIR}/tokens.json`,
  specsDir: `${KANON_DIR}/specs`,
  assets: `${KANON_DIR}/assets.json`,
  presetsDir: `${KANON_DIR}/presets`,
  cacheDir: `${KANON_DIR}/.cache`,
  inventory: `${KANON_DIR}/.cache/inventory.json`,
  context: `${KANON_DIR}/.cache/context.md`,
  report: `${KANON_DIR}/.cache/report.json`,
  reportHtml: `${KANON_DIR}/.cache/report.html`,
  verifyDir: `${KANON_DIR}/.cache/verify`,
} as const;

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

export const KanonConfigSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1).default(1),
  surface: SurfaceProfileSchema.default("workspace"),
  root: z.string().default("."),
  uiDir: z.string().default("src/components/ui"),
  cssEntry: z.string().default("src/styles/global.css"),
  designDoc: z.string().default("DESIGN.md"),
  include: z.array(z.string()).default(["src/**/*.{ts,tsx,js,jsx,astro}"]),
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
      shadowUi: RuleSeveritySchema.default("warn"),
      unusedPrimitives: RuleSeveritySchema.default("warn"),
      repeatedArbitraryValues: RuleSeveritySchema.default("warn"),
      arbitraryValueMinCount: z.number().int().min(2).default(5),
      godView: RuleSeveritySchema.default("advisory"),
      godViewMaxLines: z.number().int().positive().default(400),
      stateSoup: RuleSeveritySchema.default("advisory"),
      maxUseStatePerComponent: z.number().int().min(3).default(5),
    })
    .default({
      tokenDrift: "error",
      undefinedToken: "error",
      shadowUi: "warn",
      unusedPrimitives: "warn",
      repeatedArbitraryValues: "warn",
      arbitraryValueMinCount: 5,
      godView: "advisory",
      godViewMaxLines: 400,
      stateSoup: "advisory",
      maxUseStatePerComponent: 5,
    }),
  /** Additional custom property names/prefixes treated as defined externally (e.g. third-party libs). */
  knownExternalTokens: z.array(z.string()).default([]),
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
  exports: z.array(z.string()),
  variants: z.array(z.string()),
  usageCount: z.number().int().nonnegative(),
});
export type PrimitiveRecord = z.infer<typeof PrimitiveRecordSchema>;

export const CssTokenRecordSchema = z.object({
  name: z.string().min(1),
  lightValue: z.string().optional(),
  darkValue: z.string().optional(),
  themeMapped: z.boolean(),
});
export type CssTokenRecord = z.infer<typeof CssTokenRecordSchema>;

export const DocTokenRecordSchema = z.object({
  name: z.string().min(1),
  file: z.string().min(1),
  lightValue: z.string().optional(),
});
export type DocTokenRecord = z.infer<typeof DocTokenRecordSchema>;

export const TokenReferenceRecordSchema = z.object({
  token: z.string().min(1),
  file: z.string().min(1),
  count: z.number().int().positive(),
});
export type TokenReferenceRecord = z.infer<typeof TokenReferenceRecordSchema>;

export const CustomCssClassRecordSchema = z.object({
  className: z.string().min(1),
  file: z.string().min(1),
  usageCount: z.number().int().nonnegative(),
  matchedPrimitive: z.string().optional(),
});
export type CustomCssClassRecord = z.infer<typeof CustomCssClassRecordSchema>;

export const ArbitraryValueRecordSchema = z.object({
  value: z.string().min(1),
  count: z.number().int().positive(),
  files: z.array(z.string()),
});
export type ArbitraryValueRecord = z.infer<typeof ArbitraryValueRecordSchema>;

export const ScannedFileRecordSchema = z.object({
  file: z.string().min(1),
  lines: z.number().int().nonnegative(),
  uiImports: z.array(z.string()),
  rawInteractiveTags: z.record(z.string(), z.number().int().nonnegative()),
  useStateCount: z.number().int().nonnegative(),
  inlineStyleCount: z.number().int().nonnegative(),
});
export type ScannedFileRecord = z.infer<typeof ScannedFileRecordSchema>;

export const InventorySchema = z.object({
  version: z.literal(1),
  scannedAt: z.string().datetime(),
  root: z.string().min(1),
  durationMs: z.number().nonnegative(),
  cssEntry: z.string().optional(),
  designDoc: z.string().optional(),
  primitives: z.array(PrimitiveRecordSchema),
  cssTokens: z.array(CssTokenRecordSchema),
  docTokens: z.array(DocTokenRecordSchema),
  tokenReferences: z.array(TokenReferenceRecordSchema),
  customCssClasses: z.array(CustomCssClassRecordSchema),
  arbitraryValues: z.array(ArbitraryValueRecordSchema),
  files: z.array(ScannedFileRecordSchema),
});
export type Inventory = z.infer<typeof InventorySchema>;

export const DiagnosticSchema = z.object({
  ruleId: z.string().min(1),
  severity: DiagnosticSeveritySchema,
  file: z.string().min(1),
  /** Stable identifier used for baseline freezing across line-number shifts. */
  fingerprint: z.string().min(1),
  line: z.number().int().positive().optional(),
  message: z.string().min(1),
  suggestion: z.string().optional(),
});
export type Diagnostic = z.infer<typeof DiagnosticSchema>;

export const BaselineEntrySchema = z.object({
  fingerprint: z.string().min(1),
  ruleId: z.string().min(1),
  file: z.string().min(1),
  severity: DiagnosticSeveritySchema,
});
export type BaselineEntry = z.infer<typeof BaselineEntrySchema>;

export const BaselineSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1).default(1),
  updatedAt: z.string().datetime(),
  entries: z.array(BaselineEntrySchema).default([]),
});
export type Baseline = z.infer<typeof BaselineSchema>;
