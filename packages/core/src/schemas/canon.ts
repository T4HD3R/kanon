import { z } from "zod";
import { CANON_MANIFEST_SCHEMA_VERSION, KANON_SCHEMA_ID_PREFIX } from "../paths.js";
import {
  DensityLevelSchema,
  SurfaceArchetypeSchema,
  TargetRuntimeSchema,
  TopologyPresetSchema,
} from "./config.js";

export const OklchTupleSchema = z.object({
  /** Perceptual lightness in [0, 1] */
  l: z.number().min(0).max(1),
  /** Chroma in [0, 0.4] */
  c: z.number().min(0).max(0.4),
  /** Hue angle in degrees [0, 360] */
  h: z.number().min(0).max(360),
  /** Optional alpha in (0, 1] */
  alpha: z.number().gt(0).max(1).optional(),
});
export type OklchTuple = z.infer<typeof OklchTupleSchema>;

export const CanonColorCurveSchema = z.object({
  neutralHue: z.number().min(0).max(360),
  neutralChroma: z.number().min(0).max(0.05),
  primaryHue: z.number().min(0).max(360),
  primaryChroma: z.number().min(0).max(0.35),
  /** Light-mode surface lightness ladder: [canvas, surface1, surface2, floating] */
  lightSurfaceLadder: z.tuple([
    z.number().min(0.85).max(1),
    z.number().min(0.85).max(1),
    z.number().min(0.8).max(1),
    z.number().min(0.9).max(1),
  ]),
  /** Dark-mode surface lightness ladder: [canvas, surface1, surface2, floating] */
  darkSurfaceLadder: z.tuple([
    z.number().min(0.08).max(0.25),
    z.number().min(0.1).max(0.28),
    z.number().min(0.12).max(0.32),
    z.number().min(0.14).max(0.36),
  ]),
  /** Border contrast delta in OKLCH lightness units [subtle, strong] */
  borderLightnessDelta: z.tuple([z.number().min(0.03).max(0.2), z.number().min(0.08).max(0.35)]),
  /** Minimum WCAG 2.x contrast ratios [primaryText, mutedText, interactiveControl] */
  minContrast: z.tuple([
    z.number().min(4.5).max(21),
    z.number().min(3.0).max(21),
    z.number().min(3.0).max(21),
  ]),
  semanticHues: z
    .object({
      success: z.number().min(0).max(360).default(148),
      warning: z.number().min(0).max(360).default(78),
      danger: z.number().min(0).max(360).default(26),
      info: z.number().min(0).max(360).default(248),
    })
    .default({
      success: 148,
      warning: 78,
      danger: 26,
      info: 248,
    }),
});
export type CanonColorCurve = z.infer<typeof CanonColorCurveSchema>;

export const CanonTypographySchema = z.object({
  fontSans: z.string().min(1),
  fontMono: z.string().min(1),
  fontDisplay: z.string().min(1).optional(),
  baseSizePx: z.number().min(11).max(18),
  scaleRatio: z.number().min(1.06).max(1.5),
  maxSizesPerComponent: z.number().int().min(3).max(6).default(4),
  requireTabularNumsOnMetrics: z.boolean().default(true),
});
export type CanonTypography = z.infer<typeof CanonTypographySchema>;

export const CanonSpatialPhysicsSchema = z.object({
  gridUnitPx: z.number().int().min(2).max(8).default(4),
  controlHeightPx: z.number().int().min(24).max(56),
  minHitTargetPx: z.number().int().min(24).max(56),
  baseRadiusPx: z.number().min(0).max(24),
  darkElevationStrategy: z.enum(["luminance-hairline", "tinted-border", "ambient-shadow"]),
  maxBorderedCardNestingDepth: z.number().int().min(1).max(3).default(1),
});
export type CanonSpatialPhysics = z.infer<typeof CanonSpatialPhysicsSchema>;

export const CanonProvenanceSchema = z.object({
  source: z.enum(["builtin", "local"]),
  version: z.string().min(1),
});
export type CanonProvenance = z.infer<typeof CanonProvenanceSchema>;

export const CanonManifestSchema = z.object({
  $schema: z.string().optional(),
  schemaVersion: z.literal(CANON_MANIFEST_SCHEMA_VERSION).default(1),
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  tagline: z.string().min(1),
  targetRuntime: TargetRuntimeSchema.default("dom-tailwind-v4"),
  recommendedSurfaces: z.array(SurfaceArchetypeSchema).min(1),
  defaultTopology: TopologyPresetSchema,
  defaultDensity: DensityLevelSchema,
  defaultColorScheme: z.enum(["dark-first", "light-first", "adaptive"]),
  colors: CanonColorCurveSchema,
  typography: CanonTypographySchema,
  spatial: CanonSpatialPhysicsSchema,
  tasteDirectives: z.array(z.string().min(1)).min(3).max(8),
  bannedPatterns: z.array(z.string().min(1)).min(2).max(8),
  provenance: CanonProvenanceSchema,
});
export type CanonManifest = z.infer<typeof CanonManifestSchema>;

export function generateCanonJsonSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(CanonManifestSchema, {
    target: "draft-2020-12",
  }) as Record<string, unknown>;
  return {
    ...generated,
    $id: `${KANON_SCHEMA_ID_PREFIX}/canon-schema.json`,
    title: "Kanon Design Canon Manifest (.kanon/canon.json)",
    description:
      "Perceptual OKLCH color curves, typographic rhythm, spatial physics, and provenance for a Kanon Design Canon.",
  };
}
