import { z } from "zod";

export const KANON_DIR = ".kanon" as const;

export const KANON_PATHS = {
  dir: KANON_DIR,
  config: `${KANON_DIR}/config.json`,
  tokens: `${KANON_DIR}/tokens.json`,
  specsDir: `${KANON_DIR}/specs`,
  assets: `${KANON_DIR}/assets.json`,
  presetsDir: `${KANON_DIR}/presets`,
  cacheDir: `${KANON_DIR}/.cache`,
  inventory: `${KANON_DIR}/.cache/inventory.json`,
  context: `${KANON_DIR}/.cache/context.md`,
  report: `${KANON_DIR}/.cache/report.json`,
  verifyDir: `${KANON_DIR}/.cache/verify`,
} as const;

export const SurfaceProfileSchema = z.enum(["marketing", "workspace", "admin", "mobile"]);
export type SurfaceProfile = z.infer<typeof SurfaceProfileSchema>;

export const RuleSeveritySchema = z.enum(["off", "warn", "error"]);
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
  include: z.array(z.string()).default(["src/**/*.{ts,tsx,astro}"]),
  exclude: z.array(z.string()).default(["**/*.test.*", "**/*.stories.*", "**/dist/**"]),
  rules: z
    .object({
      unusedPrimitives: RuleSeveritySchema.default("warn"),
      shadowUi: RuleSeveritySchema.default("error"),
      tokenDrift: RuleSeveritySchema.default("error"),
      repeatedArbitraryValues: RuleSeveritySchema.default("warn"),
      missingStateMatrix: RuleSeveritySchema.default("error"),
      godViewMaxLines: z.number().int().positive().default(400),
    })
    .default({
      unusedPrimitives: "warn",
      shadowUi: "error",
      tokenDrift: "error",
      repeatedArbitraryValues: "warn",
      missingStateMatrix: "error",
      godViewMaxLines: 400,
    }),
  assets: z
    .object({
      outputDir: z.string().default("public/generated"),
      provider: z.enum(["comfyui", "cloud", "none"]).default("none"),
      endpoint: z.string().optional(),
    })
    .default({
      outputDir: "public/generated",
      provider: "none",
    }),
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

export const DiagnosticSchema = z.object({
  ruleId: z.string().min(1),
  severity: z.enum(["warn", "error"]),
  file: z.string().min(1),
  line: z.number().int().positive().optional(),
  message: z.string().min(1),
  suggestion: z.string().optional(),
});
export type Diagnostic = z.infer<typeof DiagnosticSchema>;
