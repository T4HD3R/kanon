import { z } from "zod";
import { SHELL_LOCK_SCHEMA_VERSION } from "../paths.js";
import { SurfaceArchetypeSchema, TopologyPresetSchema } from "./config.js";

export const LockedShellEntrySchema = z.object({
  shellId: z.string().min(1),
  file: z.string().min(1),
  surface: SurfaceArchetypeSchema,
  topology: TopologyPresetSchema,
  canonId: z.string().min(1),
  requiredSlots: z.array(z.string().min(1)).min(1),
  lockedRootClasses: z.array(z.string().min(1)).min(1),
  structuralAstHash: z.string().regex(/^[a-f0-9]{64}$/),
  unlockedByHuman: z.boolean().default(false),
  lockedAt: z.string().datetime(),
});
export type LockedShellEntry = z.infer<typeof LockedShellEntrySchema>;

export const ShellLockFileSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(SHELL_LOCK_SCHEMA_VERSION).default(1),
  shells: z.array(LockedShellEntrySchema).default([]),
});
export type ShellLockFile = z.infer<typeof ShellLockFileSchema>;
