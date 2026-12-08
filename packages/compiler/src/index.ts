import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  type CanonManifest,
  type CssTokenRecord,
  type DensityLevel,
  KANON_PATHS,
  type KanonConfig,
  KanonConfigSchema,
  normalizeSurfaceArchetype,
  type PrimitiveRecord,
  type SurfaceArchetype,
  type TopologyPreset,
  type UiSpec,
} from "@kanon-ui/core";
import {
  BLUEPRINT_MAX_UTF8_BYTES,
  type BlueprintInput,
  buildCompiledUiSpec,
  generateBlueprintMarkdown,
} from "./blueprint.js";
import {
  loadLockedCanonFromRepo,
  type ResolveCanonOptions,
  resolveCanon,
  saveLockedCanonToRepo,
} from "./canon-resolver.js";
import {
  BUILTIN_CANONS,
  getBuiltinCanon,
  IOS_TACTILE_CANON,
  LINEAR_PRECISION_CANON,
  listBuiltinCanons,
  MACOS_VIBRANCY_CANON,
  SWISS_EDITORIAL_CANON,
  selectDefaultCanonForSurface,
} from "./canons/index.js";
import {
  detectLegacyTailwindV3Css,
  isBrownfieldDesignSystem,
  KANON_THEME_END,
  type PatchCssOptions,
  type PatchCssResult,
  patchCssEntryWithCanon,
  renderManagedCanonCssBlock,
} from "./css-patcher.js";
import {
  type CompiledCanonTokenPair,
  type CompiledCanonTokenSet,
  clampChromaToSrgbGamut,
  compileCanonTokens,
  computeConcentricOuterRadius,
  computeTypographicScaleSteps,
  contrastRatio,
  formatOklchCss,
  isInSrgbGamut,
  type LinearSrgb,
  linearSrgbToLuminance,
  oklchRelativeLuminance,
  oklchToLinearSrgb,
  solveContrastLightness,
} from "./oklch.js";
import {
  computeShellStructuralHash,
  inspectShellAstStructure,
  loadShellLockFile,
  type ParsedShellStructure,
  PHYSICS_CLASS_PREFIXES,
  type ScaffoldShellOptions,
  type ScaffoldShellResult,
  type ShellTamperViolation,
  scaffoldSurfaceShell,
  updateShellLockState,
  verifyLockedShells,
} from "./shells/lock-hash.js";
import {
  DENSE_WORKSPACE_SHELL_TEMPLATE,
  DESKTOP_WINDOW_SHELL_TEMPLATE,
  getShellTemplateForSurface,
  MOBILE_TAB_SHEET_SHELL_TEMPLATE,
  SHELL_TEMPLATES_BY_SURFACE,
  type ShellTemplateSpec,
  SWISS_EDITORIAL_SHELL_TEMPLATE,
} from "./shells/templates.js";
import { assertWithinWorkspace, atomicWriteFile } from "./workspace-guard.js";

export {
  assertWithinWorkspace,
  atomicWriteFile,
  BLUEPRINT_MAX_UTF8_BYTES,
  type BlueprintInput,
  BUILTIN_CANONS,
  buildCompiledUiSpec,
  type CompiledCanonTokenPair,
  type CompiledCanonTokenSet,
  clampChromaToSrgbGamut,
  compileCanonTokens,
  computeConcentricOuterRadius,
  computeShellStructuralHash,
  computeTypographicScaleSteps,
  contrastRatio,
  DENSE_WORKSPACE_SHELL_TEMPLATE,
  DESKTOP_WINDOW_SHELL_TEMPLATE,
  detectLegacyTailwindV3Css,
  formatOklchCss,
  generateBlueprintMarkdown,
  getBuiltinCanon,
  getShellTemplateForSurface,
  IOS_TACTILE_CANON,
  inspectShellAstStructure,
  isBrownfieldDesignSystem,
  isInSrgbGamut,
  KANON_THEME_END,
  LINEAR_PRECISION_CANON,
  type LinearSrgb,
  linearSrgbToLuminance,
  listBuiltinCanons,
  loadLockedCanonFromRepo,
  loadShellLockFile,
  MACOS_VIBRANCY_CANON,
  MOBILE_TAB_SHEET_SHELL_TEMPLATE,
  oklchRelativeLuminance,
  oklchToLinearSrgb,
  type ParsedShellStructure,
  type PatchCssOptions,
  type PatchCssResult,
  PHYSICS_CLASS_PREFIXES,
  patchCssEntryWithCanon,
  type ResolveCanonOptions,
  renderManagedCanonCssBlock,
  resolveCanon,
  type ScaffoldShellOptions,
  type ScaffoldShellResult,
  SHELL_TEMPLATES_BY_SURFACE,
  type ShellTamperViolation,
  type ShellTemplateSpec,
  SWISS_EDITORIAL_CANON,
  SWISS_EDITORIAL_SHELL_TEMPLATE,
  saveLockedCanonToRepo,
  scaffoldSurfaceShell,
  selectDefaultCanonForSurface,
  solveContrastLightness,
  updateShellLockState,
  verifyLockedShells,
};

export interface ArchitectWorkspaceOptions {
  cwd: string;
  workspaceRoot: string;
  config: KanonConfig;
  intent?: string | undefined;
  surface?: SurfaceArchetype | undefined;
  canonId?: string | undefined;
  topology?: TopologyPreset | undefined;
  density?: DensityLevel | undefined;
  primaryHue?: number | undefined;
  viewId?: string | undefined;
  forceCanon?: boolean | undefined;
  restoreShellsOnly?: boolean | undefined;
  existingCssTokens?: readonly CssTokenRecord[] | undefined;
  existingPrimitives?: readonly PrimitiveRecord[] | undefined;
  appFileCount?: number | undefined;
}

export interface ArchitectWorkspaceResult {
  surface: SurfaceArchetype;
  canon: CanonManifest;
  canonMode: "applied" | "repo-native";
  cssPatch: PatchCssResult;
  shell: ScaffoldShellResult;
  spec: UiSpec;
  specPath: string;
  blueprintPath: string;
  blueprintMarkdown: string;
  updatedConfig: KanonConfig;
}

/**
 * End-to-end deterministic Design Compiler entrypoint (`kanon architect` & MCP `kanon_architect`):
 * 1. Validates config and resolves target SurfaceArchetype & offline CanonManifest.
 * 2. When `restoreShellsOnly` is set, restores locked AppShells without mutating CSS, config, or specs.
 * 3. Otherwise patches CSS entry with WCAG-verified OKLCH tokens (preserving Brownfield tokens safely),
 *    emits the locked Surface AppShell TSX, and writes `.kanon/specs/<viewId>.json`, `.kanon/canon.json`,
 *    `.kanon/config.json`, and `<350-token` `blueprint.md`.
 */
export async function architectWorkspace(
  options: ArchitectWorkspaceOptions,
): Promise<ArchitectWorkspaceResult> {
  const validatedConfig = KanonConfigSchema.parse(options.config);
  const absCwd = path.resolve(options.cwd);
  const rootDir = path.resolve(absCwd, validatedConfig.root);
  const surface = options.surface ?? normalizeSurfaceArchetype(validatedConfig.surface);
  const cssAbsPath = path.resolve(rootDir, validatedConfig.cssEntry);

  const requestedCanonId =
    options.canonId ??
    validatedConfig.canon ??
    loadLockedCanonFromRepo(absCwd, options.workspaceRoot)?.id;
  const canon = requestedCanonId
    ? resolveCanon({
        idOrPath: requestedCanonId,
        cwd: absCwd,
        workspaceRoot: options.workspaceRoot,
        persistLock: false,
      })
    : selectDefaultCanonForSurface(surface);

  const topology = options.topology ?? canon.defaultTopology;
  const density = options.density ?? canon.defaultDensity;

  // `--restore-shells` must ONLY restore locked AppShell files & lock hashes without side effects on CSS/specs/config
  if (options.restoreShellsOnly) {
    const shell = scaffoldSurfaceShell({
      cwd: absCwd,
      rootDir,
      workspaceRoot: options.workspaceRoot,
      shellDir: validatedConfig.shellDir,
      surface,
      topology,
      canonId: canon.id,
      restoreOnly: true,
    });
    const viewId = options.viewId ?? "main";
    const spec = buildCompiledUiSpec({
      viewId,
      intent: options.intent ?? `${canon.name} ${surface} application`,
      surface,
      canonId: canon.id,
      shellTemplate: shell.template,
      primitives: options.existingPrimitives ?? [],
    });
    const blueprintMarkdown = generateBlueprintMarkdown({
      config: validatedConfig,
      surface,
      canon,
      canonMode: "applied",
      density,
      topology,
      shellTemplate: shell.template,
      shellEntry: shell.entry,
      primitives: options.existingPrimitives ?? [],
    });
    return {
      surface,
      canon,
      canonMode: "applied",
      cssPatch: {
        mode: "brownfield-preserved",
        legacyTailwindV3: false,
        cssAbsPath,
      },
      shell,
      spec,
      specPath: `${KANON_PATHS.specsDir}/${spec.id}.json`,
      blueprintPath: KANON_PATHS.blueprint,
      blueprintMarkdown,
      updatedConfig: validatedConfig,
    };
  }

  const cssPatch = patchCssEntryWithCanon({
    cssAbsPath,
    workspaceRoot: options.workspaceRoot,
    canon,
    existingCssTokens: options.existingCssTokens,
    appFileCount: options.appFileCount,
    primaryHueOverride: options.primaryHue,
    forceCanon: options.forceCanon,
  });

  const canonMode: "applied" | "repo-native" =
    cssPatch.mode === "brownfield-preserved" ? "repo-native" : "applied";

  // Persist `.kanon/canon.json` only after CSS patching succeeds (and only if applied or explicitly requested)
  if (canonMode === "applied" || options.canonId !== undefined) {
    saveLockedCanonToRepo(absCwd, options.workspaceRoot, canon);
  }

  const shell = scaffoldSurfaceShell({
    cwd: absCwd,
    rootDir,
    workspaceRoot: options.workspaceRoot,
    shellDir: validatedConfig.shellDir,
    surface,
    topology,
    canonId: canon.id,
    restoreOnly: false,
  });

  const viewId = options.viewId ?? "main";
  const spec = buildCompiledUiSpec({
    viewId,
    intent: options.intent ?? `${canon.name} ${surface} application`,
    surface,
    canonId: canon.id,
    shellTemplate: shell.template,
    primitives: options.existingPrimitives ?? [],
  });

  const specRelPath = `${KANON_PATHS.specsDir}/${spec.id}.json`;
  const specAbsPath = path.resolve(absCwd, specRelPath);
  atomicWriteFile(
    options.workspaceRoot,
    specAbsPath,
    `${JSON.stringify(spec, null, 2)}\n`,
    specRelPath,
  );

  const updatedConfig = KanonConfigSchema.parse({
    ...validatedConfig,
    surface,
    ...(canonMode === "applied" || options.canonId !== undefined ? { canon: canon.id } : {}),
  });
  const configPath = path.resolve(absCwd, KANON_PATHS.config);
  let shouldWriteConfig = true;
  if (existsSync(configPath)) {
    try {
      const prevRaw = readFileSync(configPath, "utf8");
      const nextRaw = `${JSON.stringify(updatedConfig, null, 2)}\n`;
      shouldWriteConfig = prevRaw !== nextRaw;
    } catch {
      shouldWriteConfig = true;
    }
  }
  if (shouldWriteConfig) {
    atomicWriteFile(
      options.workspaceRoot,
      configPath,
      `${JSON.stringify(updatedConfig, null, 2)}\n`,
      KANON_PATHS.config,
    );
  }

  const blueprintMarkdown = generateBlueprintMarkdown({
    config: updatedConfig,
    surface,
    canon,
    canonMode,
    density,
    topology,
    shellTemplate: shell.template,
    shellEntry: shell.entry,
    primitives: options.existingPrimitives ?? [],
  });

  const blueprintAbsPath = path.resolve(absCwd, KANON_PATHS.blueprint);
  atomicWriteFile(
    options.workspaceRoot,
    blueprintAbsPath,
    blueprintMarkdown,
    KANON_PATHS.blueprint,
  );

  const cacheGitignorePath = path.resolve(absCwd, KANON_PATHS.cacheDir, ".gitignore");
  if (!existsSync(cacheGitignorePath)) {
    atomicWriteFile(
      options.workspaceRoot,
      cacheGitignorePath,
      "*\n!.gitignore\n",
      `${KANON_PATHS.cacheDir}/.gitignore`,
    );
  }

  return {
    surface,
    canon,
    canonMode,
    cssPatch,
    shell,
    spec,
    specPath: specRelPath,
    blueprintPath: KANON_PATHS.blueprint,
    blueprintMarkdown,
    updatedConfig,
  };
}
