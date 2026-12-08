import { z } from "zod";
import { AUTOPSY_SCHEMA_VERSION } from "../paths.js";
import { SurfaceArchetypeSchema } from "./config.js";
import { DiagnosticSchema } from "./diagnostics.js";

export const AutopsyGradeSchema = z.enum(["S", "A", "B", "C", "D", "F"]);
export type AutopsyGrade = z.infer<typeof AutopsyGradeSchema>;

export const AutopsyPillarIdSchema = z.enum([
  "surface-physics",
  "token-elevation",
  "structural-hygiene",
  "typographic-spatial",
  "interaction-honesty",
]);
export type AutopsyPillarId = z.infer<typeof AutopsyPillarIdSchema>;

export const AutopsyDeductionSchema = z.object({
  ruleId: z.string().min(1),
  count: z.number().int().positive(),
  pointsLost: z.number().nonnegative(),
  headline: z.string().min(1),
});
export type AutopsyDeduction = z.infer<typeof AutopsyDeductionSchema>;

export const AutopsyPillarScoreSchema = z.object({
  id: AutopsyPillarIdSchema,
  label: z.string().min(1),
  weight: z.number().gt(0).max(1),
  score: z.number().min(0).max(100),
  deductions: z.array(AutopsyDeductionSchema),
});
export type AutopsyPillarScore = z.infer<typeof AutopsyPillarScoreSchema>;

export const AutopsyReportSchema = z.object({
  schemaVersion: z.literal(AUTOPSY_SCHEMA_VERSION),
  scannedAt: z.string().datetime(),
  durationMs: z.number().nonnegative(),
  inferredSurface: SurfaceArchetypeSchema,
  detectedLandingPageLeak: z.boolean(),
  fidelityScore: z.number().int().min(0).max(100),
  slopIndexPercent: z.number().int().min(0).max(100),
  grade: AutopsyGradeSchema,
  verdict: z.string().min(1),
  pillars: z.array(AutopsyPillarScoreSchema).length(5),
  topFindings: z.array(DiagnosticSchema).max(10),
  recommendedCommand: z.string().min(1),
});
export type AutopsyReport = z.infer<typeof AutopsyReportSchema>;
