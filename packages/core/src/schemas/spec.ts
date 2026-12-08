import { z } from "zod";
import { RequiredViewStateSchema, SurfaceProfileSchema } from "./config.js";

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
  canon: z.string().min(1).optional(),
  shellId: z.string().min(1).optional(),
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
