import { z } from "zod";
import { KANON_SCHEMA_ID_PREFIX } from "../paths.js";

/**
 * Cross-platform Target Runtime IR.
 * v1.0 fully implements "dom-tailwind-v4" (Web, Electron/Tauri Desktop, Capacitor/PWA Mobile).
 * "rn-nativewind" is reserved in the IR so Expo/React Native support requires zero config migration.
 */
export const TargetRuntimeSchema = z.enum(["dom-tailwind-v4", "rn-nativewind"]);
export type TargetRuntime = z.infer<typeof TargetRuntimeSchema>;

export const SurfaceArchetypeSchema = z.enum([
  "desktop-app",
  "mobile-app",
  "dense-workspace",
  "editorial-web",
]);
export type SurfaceArchetype = z.infer<typeof SurfaceArchetypeSchema>;

export const LegacySurfaceProfileSchema = z.enum(["marketing", "workspace", "admin", "mobile"]);
export type LegacySurfaceProfile = z.infer<typeof LegacySurfaceProfileSchema>;

export const SurfaceProfileSchema = z.enum([
  "marketing",
  "workspace",
  "admin",
  "mobile",
  "desktop-app",
  "mobile-app",
  "dense-workspace",
  "editorial-web",
]);
export type SurfaceProfile = z.infer<typeof SurfaceProfileSchema>;

export function normalizeSurfaceArchetype(surface: SurfaceProfile): SurfaceArchetype {
  switch (surface) {
    case "desktop-app":
      return "desktop-app";
    case "mobile-app":
    case "mobile":
      return "mobile-app";
    case "dense-workspace":
    case "workspace":
    case "admin":
      return "dense-workspace";
    case "editorial-web":
    case "marketing":
      return "editorial-web";
  }
}

export const DensityLevelSchema = z.enum(["compact", "comfortable", "spacious"]);
export type DensityLevel = z.infer<typeof DensityLevelSchema>;

export const TopologyPresetSchema = z.enum([
  "rail-sidebar-canvas-inspector",
  "sidebar-master-detail",
  "command-table-drawer",
  "mobile-tab-stack-sheet",
  "editorial-asymmetric-grid",
]);
export type TopologyPreset = z.infer<typeof TopologyPresetSchema>;

export const FailOnConditionSchema = z.enum(["error", "regression"]);
export type FailOnCondition = z.infer<typeof FailOnConditionSchema>;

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

export const TokenBlockKindSchema = z.enum([":root", ".dark", "@theme", "@theme inline"]);
export type TokenBlockKind = z.infer<typeof TokenBlockKindSchema>;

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

export const DEFAULT_KANON_RULES = {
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
  primitiveApiMismatch: "error",
  shellTamper: "error",
  surfaceTopologyMismatch: "warn",
  nestedCardEntropy: "warn",
  slopCliche: "warn",
  typographicEntropy: "warn",
  missingTabularNums: "warn",
  darkModeAsymmetry: "warn",
  darkShadowElevation: "warn",
  facadeControl: "warn",
  opticalRadiusMismatch: "advisory",
} as const;

export const KanonRulesConfigSchema = z.object({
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
  primitiveApiMismatch: RuleSeveritySchema.default("error"),
  shellTamper: RuleSeveritySchema.default("error"),
  surfaceTopologyMismatch: RuleSeveritySchema.default("warn"),
  nestedCardEntropy: RuleSeveritySchema.default("warn"),
  slopCliche: RuleSeveritySchema.default("warn"),
  typographicEntropy: RuleSeveritySchema.default("warn"),
  missingTabularNums: RuleSeveritySchema.default("warn"),
  darkModeAsymmetry: RuleSeveritySchema.default("warn"),
  darkShadowElevation: RuleSeveritySchema.default("warn"),
  facadeControl: RuleSeveritySchema.default("warn"),
  opticalRadiusMismatch: RuleSeveritySchema.default("advisory"),
});
export type KanonRulesConfig = z.infer<typeof KanonRulesConfigSchema>;

export const KanonConfigSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1).default(1),
  targetRuntime: TargetRuntimeSchema.default("dom-tailwind-v4"),
  surface: SurfaceProfileSchema.default("workspace"),
  canon: z.string().min(1).optional(),
  root: RelativeConfigRootSchema.default("."),
  uiDir: NonEmptyPathSchema.default("src/components/ui"),
  compositeDirs: z.array(NonEmptyPathSchema).default(["src/components/shared"]),
  shellDir: NonEmptyPathSchema.default("src/components/kanon"),
  routeDirs: z.array(NonEmptyPathSchema).default(["src/app", "src/pages", "src/routes"]),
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
  rules: KanonRulesConfigSchema.default({ ...DEFAULT_KANON_RULES }),
  /** Additional custom property names/prefixes treated as defined externally (e.g. third-party libs). */
  knownExternalTokens: z.array(z.string()).default([]),
  /** Conditions that cause `kanon check` to exit with code 1. */
  failOn: z.array(FailOnConditionSchema).default(["error"]),
});
export type KanonConfig = z.infer<typeof KanonConfigSchema>;

export function generateConfigJsonSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(KanonConfigSchema, {
    target: "draft-2020-12",
  }) as Record<string, unknown>;
  return {
    ...generated,
    $id: `${KANON_SCHEMA_ID_PREFIX}/config-schema.json`,
    title: "Kanon Repository Configuration (.kanon/config.json)",
    description: "Configuration schema for Kanon Design Compiler and UI Engineering Harness.",
  };
}
