import type { CanonManifest, SurfaceArchetype } from "@kanon-ui/core";
import {
  IOS_TACTILE_CANON,
  LINEAR_PRECISION_CANON,
  MACOS_VIBRANCY_CANON,
  SWISS_EDITORIAL_CANON,
} from "./builtin.js";

export {
  IOS_TACTILE_CANON,
  LINEAR_PRECISION_CANON,
  MACOS_VIBRANCY_CANON,
  SWISS_EDITORIAL_CANON,
} from "./builtin.js";

export const BUILTIN_CANONS: ReadonlyMap<string, CanonManifest> = new Map<string, CanonManifest>([
  [LINEAR_PRECISION_CANON.id, LINEAR_PRECISION_CANON],
  [MACOS_VIBRANCY_CANON.id, MACOS_VIBRANCY_CANON],
  [IOS_TACTILE_CANON.id, IOS_TACTILE_CANON],
  [SWISS_EDITORIAL_CANON.id, SWISS_EDITORIAL_CANON],
]);

export function listBuiltinCanons(): CanonManifest[] {
  return [...BUILTIN_CANONS.values()];
}

export function getBuiltinCanon(id: string): CanonManifest | undefined {
  const cleaned = id.startsWith("builtin:") ? id.slice("builtin:".length) : id;
  return BUILTIN_CANONS.get(cleaned);
}

export function selectDefaultCanonForSurface(surface: SurfaceArchetype): CanonManifest {
  switch (surface) {
    case "desktop-app":
      return MACOS_VIBRANCY_CANON;
    case "mobile-app":
      return IOS_TACTILE_CANON;
    case "editorial-web":
      return SWISS_EDITORIAL_CANON;
    case "dense-workspace":
      return LINEAR_PRECISION_CANON;
  }
}
