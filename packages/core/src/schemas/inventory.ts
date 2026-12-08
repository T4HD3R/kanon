import { z } from "zod";
import { TokenBlockKindSchema } from "./config.js";
import { SourceLocationSchema } from "./diagnostics.js";

export const PrimitiveDialectSchema = z.enum(["radix", "base-ui", "plain"]);
export type PrimitiveDialect = z.infer<typeof PrimitiveDialectSchema>;

export const PrimitiveKindSchema = z.enum(["primitive", "composite", "shell"]);
export type PrimitiveKind = z.infer<typeof PrimitiveKindSchema>;

export const PrimitiveRecordSchema = z.object({
  name: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive().optional(),
  importSpecifier: z.string().min(1).optional(),
  kind: PrimitiveKindSchema.optional(),
  dialect: PrimitiveDialectSchema.optional(),
  slots: z.array(z.string()).optional(),
  exports: z.array(z.string()),
  variants: z.array(z.string()),
  /** Per-exported-component closed `variant` literal sets resolved without cross-component merging. */
  componentVariants: z.record(z.string(), z.array(z.string())).optional(),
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

export const TopologyFindingRecordSchema = SourceLocationSchema.extend({
  kind: z.enum([
    "hero-leak",
    "marketing-footer-leak",
    "missing-shell-on-route",
    "mobile-wide-table",
  ]),
  detail: z.string().min(1),
});
export type TopologyFindingRecord = z.infer<typeof TopologyFindingRecordSchema>;

export const NestedCardFindingRecordSchema = SourceLocationSchema.extend({
  outerLine: z.number().int().positive(),
  depth: z.number().int().min(2),
});
export type NestedCardFindingRecord = z.infer<typeof NestedCardFindingRecordSchema>;

export const SlopClicheFindingRecordSchema = SourceLocationSchema.extend({
  kind: z.enum(["purple-indigo-gradient", "decorative-blur-orb", "emoji-chrome-icon"]),
  token: z.string().min(1),
});
export type SlopClicheFindingRecord = z.infer<typeof SlopClicheFindingRecordSchema>;

export const TypographicEntropyFindingRecordSchema = SourceLocationSchema.extend({
  componentName: z.string().min(1),
  distinctSizes: z.array(z.string().min(1)),
});
export type TypographicEntropyFindingRecord = z.infer<typeof TypographicEntropyFindingRecordSchema>;

export const OpticalRadiusFindingRecordSchema = SourceLocationSchema.extend({
  outerLine: z.number().int().positive(),
  outerRadiusPx: z.number().nonnegative(),
  innerRadiusPx: z.number().nonnegative(),
  paddingPx: z.number().positive(),
});
export type OpticalRadiusFindingRecord = z.infer<typeof OpticalRadiusFindingRecordSchema>;

export const FacadeControlFindingRecordSchema = SourceLocationSchema.extend({
  kind: z.enum(["noop-handler", "console-only-handler", "placeholder-href", "unwired-button"]),
  tag: z.string().min(1),
});
export type FacadeControlFindingRecord = z.infer<typeof FacadeControlFindingRecordSchema>;

export const PrimitiveMismatchFindingRecordSchema = SourceLocationSchema.extend({
  kind: z.enum(["as-child-on-base-ui", "render-on-radix", "unknown-variant-literal"]),
  component: z.string().min(1),
  prop: z.string().min(1),
  value: z.string().optional(),
  allowedValues: z.array(z.string()).optional(),
});
export type PrimitiveMismatchFindingRecord = z.infer<typeof PrimitiveMismatchFindingRecordSchema>;

export const CachedFileMetaSchema = z.object({
  mtimeMs: z.number().nonnegative(),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type CachedFileMeta = z.infer<typeof CachedFileMetaSchema>;

export const ScannedFileRecordSchema = z.object({
  file: z.string().min(1),
  lines: z.number().int().nonnegative(),
  uiImports: z.array(z.string()),
  compositeImports: z.array(z.string()).optional(),
  shellImports: z.array(z.string()).optional(),
  rawInteractiveTags: z.record(z.string(), z.number().int().nonnegative()),
  rawInteractiveTagLines: z.record(z.string(), z.array(z.number().int().positive())),
  rawInteractiveTagLocations: z.record(z.string(), z.array(RawTagOccurrenceSchema)).optional(),
  rawOverlayLocations: z.array(SourceLocationSchema).optional(),
  useStateCount: z.number().int().nonnegative(),
  firstUseStateLine: z.number().int().positive().optional(),
  firstUseStateColumn: z.number().int().positive().optional(),
  inlineStyleCount: z.number().int().nonnegative(),
  cacheMeta: CachedFileMetaSchema.optional(),
  topologyFindings: z.array(TopologyFindingRecordSchema).optional(),
  nestedCardFindings: z.array(NestedCardFindingRecordSchema).optional(),
  slopClicheFindings: z.array(SlopClicheFindingRecordSchema).optional(),
  typographicEntropyFindings: z.array(TypographicEntropyFindingRecordSchema).optional(),
  missingTabularNumsLocations: z.array(SourceLocationSchema).optional(),
  opticalRadiusFindings: z.array(OpticalRadiusFindingRecordSchema).optional(),
  darkShadowLocations: z.array(SourceLocationSchema).optional(),
  facadeControlFindings: z.array(FacadeControlFindingRecordSchema).optional(),
  primitiveMismatchFindings: z.array(PrimitiveMismatchFindingRecordSchema).optional(),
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
  composites: z.array(PrimitiveRecordSchema).optional(),
  shells: z.array(PrimitiveRecordSchema).optional(),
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
