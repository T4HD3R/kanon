import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import {
  type ArbitraryValueRecord,
  AssetManifestSchema,
  ComponentsJsonSchema,
  type CustomCssClassRecord,
  type Diagnostic,
  type Inventory,
  KANON_PATHS,
  type KanonConfig,
  type SourceLocation,
  type TokenReferenceRecord,
} from "@kanon-ui/core";
import { glob } from "tinyglobby";
import { type BrokenAssetFinding, evaluateRules, matchShadowPrimitive } from "./check.js";
import { scanPrimitiveFile, scanSourceFile, type UiImportContext } from "./code-scanner.js";
import { findWorkspaceRoot, loadPathAliases, resolveRealPath } from "./config-discovery.js";
import { renderContextMarkdown } from "./context-renderer.js";
import { scanCssGraph } from "./css-scanner.js";
import { scanDesignDoc } from "./doc-scanner.js";
import { getManagedTokenBlockLineRange } from "./doc-sync.js";

export {
  applyBaseline,
  type BaselineDiff,
  type BaselineOptions,
  createBaseline,
} from "./baseline.js";
export { type BrokenAssetFinding, evaluateRules } from "./check.js";
export {
  assertWithinBoundary,
  type DiscoveredProjectConfig,
  discoverProjectConfig,
  findWorkspaceRoot,
} from "./config-discovery.js";
export {
  classifyTokenGroup,
  renderContextMarkdown,
  resolvePrimitiveImportPath,
  type TokenSemanticGroup,
} from "./context-renderer.js";
export {
  type DocSyncResult,
  hasManagedTokenBlock,
  KANON_TOKENS_END,
  KANON_TOKENS_START,
  syncDesignDoc,
} from "./doc-sync.js";
export {
  type ChangedFilesResult,
  filterDiagnosticsByChangedFiles,
  getChangedFiles,
} from "./git-changed.js";
export { type HtmlReportInput, renderHtmlReport } from "./html-reporter.js";
export {
  type AgentsSyncResult,
  detectProjectTooling,
  KANON_AGENTS_END,
  KANON_AGENTS_START,
  type ProjectToolingInfo,
  renderAgentsGuardrailBlock,
  syncAgentsDoc,
} from "./init-helper.js";
export {
  type InspectNotFoundResult,
  type InspectPrimitiveResult,
  type InspectResult,
  type InspectTokenResult,
  inspectTarget,
} from "./inspect.js";
export { renderSarifReport, type SarifLog, type SarifRenderOptions } from "./sarif-reporter.js";

export interface ScanResult {
  inventory: Inventory;
  diagnostics: Diagnostic[];
  contextMarkdown: string;
}

export interface ScanRepositoryOptions {
  /** Override whether a missing `config.cssEntry` should emit `kanon/missing-css-entry`. */
  expectCssEntry?: boolean;
}

function hasDeclaredComponentsCss(rootDir: string): boolean {
  const componentsJsonPath = path.resolve(rootDir, "components.json");
  if (!existsSync(componentsJsonPath)) {
    return false;
  }
  try {
    const parsed = ComponentsJsonSchema.parse(JSON.parse(readFileSync(componentsJsonPath, "utf8")));
    return Boolean(parsed.tailwind?.css?.trim());
  } catch {
    return false;
  }
}

function isExistingFile(absPath: string): boolean {
  try {
    return statSync(absPath).isFile();
  } catch {
    return false;
  }
}

function normalizeFsPath(p: string): string {
  const resolved = resolveRealPath(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function validateAssetManifest(
  cwd: string,
  rootDir: string,
  workspaceRoot: string,
): BrokenAssetFinding[] {
  const cwdManifestPath = path.resolve(cwd, KANON_PATHS.assets);
  const rootManifestPath = path.resolve(rootDir, KANON_PATHS.assets);
  const manifestPath = isExistingFile(cwdManifestPath)
    ? cwdManifestPath
    : isExistingFile(rootManifestPath)
      ? rootManifestPath
      : undefined;
  if (!manifestPath) {
    return [];
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse ${KANON_PATHS.assets} at ${manifestPath}: ${msg}`, {
      cause: err,
    });
  }

  const manifest = AssetManifestSchema.parse(parsedRaw);
  const broken: BrokenAssetFinding[] = [];
  const realWorkspace = resolveRealPath(workspaceRoot);

  for (const asset of manifest.assets) {
    if (path.isAbsolute(asset.path)) {
      broken.push({
        id: asset.id,
        path: asset.path,
        reason: "asset path must be relative to the repository",
      });
      continue;
    }
    const candidateAbs = path.resolve(rootDir, asset.path);
    const realCandidate = resolveRealPath(candidateAbs);
    const rel = path.relative(realWorkspace, realCandidate);
    if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      broken.push({
        id: asset.id,
        path: asset.path,
        reason: "asset path escapes repository boundary",
      });
      continue;
    }
    if (!isExistingFile(candidateAbs)) {
      broken.push({
        id: asset.id,
        path: asset.path,
        reason: "file does not exist on disk",
      });
    }
  }

  return broken;
}

/**
 * Scans a frontend repository using tinyglobby + oxc-parser + lightningcss
 * and evaluates deterministic Kanon rules. Fully read-only.
 */
export async function scanRepository(
  cwd: string,
  config: KanonConfig,
  options?: ScanRepositoryOptions,
): Promise<ScanResult> {
  const start = performance.now();
  const rootDir = path.resolve(cwd, config.root);
  const workspaceRoot = findWorkspaceRoot(rootDir);
  const uiDirAbs = path.resolve(rootDir, config.uiDir);
  const uiDirNorm = config.uiDir.replace(/\\/g, "/").replace(/\/+$/, "");

  // 1. Scan CSS entry graph (entry + extra entries + recursive local/package @imports) via LightningCSS
  const cssResult = scanCssGraph(rootDir, [config.cssEntry, ...config.cssEntries]);
  const hasCss = cssResult.cssFiles.length > 0;
  const definedTokens = new Set<string>(cssResult.definedTokens);
  const tokenReferences: TokenReferenceRecord[] = [...cssResult.tokenReferences];

  // 2. Scan DESIGN.md (if present) for doc-to-code token drift checks
  const docAbsPath = path.resolve(rootDir, config.designDoc);
  const hasDoc = existsSync(docAbsPath);
  const docTokens = hasDoc ? scanDesignDoc(docAbsPath, config.designDoc) : [];
  const managedDocBlockRange = hasDoc
    ? getManagedTokenBlockLineRange(readFileSync(docAbsPath, "utf8"))
    : undefined;

  // 3. Scan installed UI primitives via tinyglobby + oxc-parser (excluding barrel index.* files)
  const primitivePaths = existsSync(uiDirAbs)
    ? await glob(["**/*.{ts,tsx,js,jsx}"], {
        cwd: uiDirAbs,
        absolute: true,
        ignore: [
          "**/*.test.*",
          "**/*.spec.*",
          "**/*.stories.*",
          "index.ts",
          "index.tsx",
          "index.js",
          "index.jsx",
        ],
      })
    : [];

  const primitiveResults = primitivePaths
    .toSorted()
    .map((absPath) => scanPrimitiveFile(rootDir, absPath));
  const primitives = primitiveResults.map((r) => r.record);
  const exportToPrimitive = new Map<string, string>();
  for (const r of primitiveResults) {
    for (const tok of r.definedInlineTokens) {
      definedTokens.add(tok);
    }
    tokenReferences.push(...r.tokenReferences);
    for (const expName of r.record.exports) {
      if (!exportToPrimitive.has(expName)) {
        exportToPrimitive.set(expName, r.record.name);
      }
    }
  }
  const primitiveByName = new Map(primitives.map((p) => [p.name, p]));
  const knownPrimitiveNames = new Set(primitiveByName.keys());

  // 4. Scan application source files (excluding UI primitives directory)
  const pathAliases = loadPathAliases(rootDir);
  const uiImportCtx: UiImportContext = {
    rootDir,
    uiDirAbs,
    uiDirNorm,
    uiImportAliases: config.uiImportAliases,
    pathAliases,
    knownPrimitives: knownPrimitiveNames,
    exportToPrimitive,
  };

  const ignorePatterns = [...config.exclude];
  if (!uiDirNorm.startsWith("..")) {
    ignorePatterns.push(`${uiDirNorm}/**`);
  }

  const rawSourcePaths = await glob(config.include, {
    cwd: rootDir,
    absolute: true,
    ignore: ignorePatterns,
  });

  const uiDirKey = normalizeFsPath(uiDirAbs);
  const uiDirPrefix = `${uiDirKey}${path.sep}`;
  const sourcePaths = rawSourcePaths.filter((absPath) => {
    const resolved = normalizeFsPath(absPath);
    return resolved !== uiDirKey && !resolved.startsWith(uiDirPrefix);
  });

  const files = [];
  const arbitraryMap = new Map<string, { files: Set<string>; locations: SourceLocation[] }>();
  const customClassLocations = new Map<string, SourceLocation[]>();
  const ignoredGodViewFiles = new Set<string>();
  const ignoredStateSoupFiles = new Set<string>();

  for (const absPath of sourcePaths.toSorted()) {
    const contribution = scanSourceFile(absPath, uiImportCtx);
    files.push(contribution.record);

    if (contribution.ignoredGodView) {
      ignoredGodViewFiles.add(contribution.record.file);
    }
    if (contribution.ignoredStateSoup) {
      ignoredStateSoupFiles.add(contribution.record.file);
    }

    for (const tok of contribution.definedInlineTokens) {
      definedTokens.add(tok);
    }
    tokenReferences.push(...contribution.tokenReferences);

    for (const primName of contribution.record.uiImports) {
      const target = primitiveByName.get(primName);
      if (target) {
        target.usageCount += 1;
      }
    }

    for (const arb of contribution.arbitraryValues) {
      const entry = arbitraryMap.get(arb.value) ?? {
        files: new Set<string>(),
        locations: [],
      };
      entry.files.add(contribution.record.file);
      entry.locations.push({ file: contribution.record.file, line: arb.line });
      arbitraryMap.set(arb.value, entry);
    }

    for (const tok of contribution.classTokens) {
      if (cssResult.customClasses.has(tok.value)) {
        const list = customClassLocations.get(tok.value) ?? [];
        list.push({ file: contribution.record.file, line: tok.line });
        customClassLocations.set(tok.value, list);
      }
    }
  }

  const ignoredShadowClasses = new Set<string>();
  const customCssClasses: CustomCssClassRecord[] = [...cssResult.customClasses.entries()]
    .map(([className, decl]) => {
      if (decl.ignoredShadowUi) {
        ignoredShadowClasses.add(className);
      }
      const matchedPrimitive = matchShadowPrimitive(className, knownPrimitiveNames);
      const locations = customClassLocations.get(className) ?? [];
      const record: CustomCssClassRecord = {
        className,
        file: decl.file,
        line: decl.line,
        usageCount: locations.length,
        locations,
      };
      if (matchedPrimitive) {
        record.matchedPrimitive = matchedPrimitive;
      }
      return record;
    })
    .filter((item) => item.usageCount > 0)
    .toSorted((a, b) => b.usageCount - a.usageCount || a.className.localeCompare(b.className));

  const arbitraryValues: ArbitraryValueRecord[] = [...arbitraryMap.entries()]
    .map(([value, meta]) => ({
      value,
      count: meta.locations.length,
      files: [...meta.files].toSorted(),
      locations: meta.locations,
    }))
    .toSorted((a, b) => b.count - a.count || a.value.localeCompare(b.value));

  const brokenAssets = validateAssetManifest(cwd, rootDir, workspaceRoot);

  const expectCssEntry =
    options?.expectCssEntry ??
    (existsSync(path.resolve(cwd, KANON_PATHS.config)) ||
      config.cssEntries.length > 0 ||
      config.cssEntry !== "src/styles/global.css" ||
      hasDeclaredComponentsCss(rootDir));

  const durationMs = Math.round((performance.now() - start) * 10) / 10;

  const normalizedCssEntry = path
    .relative(rootDir, path.resolve(rootDir, config.cssEntry))
    .replace(/\\/g, "/");
  const effectiveCssEntry = cssResult.cssFiles.includes(normalizedCssEntry)
    ? normalizedCssEntry
    : (cssResult.cssFiles[0] ?? normalizedCssEntry);

  const inventory: Inventory = {
    version: 1,
    scannedAt: new Date().toISOString(),
    root: rootDir,
    durationMs,
    ...(hasCss ? { cssEntry: effectiveCssEntry, cssFiles: cssResult.cssFiles } : {}),
    ...(hasDoc ? { designDoc: config.designDoc } : {}),
    primitives,
    cssTokens: cssResult.tokens,
    docTokens,
    tokenReferences,
    customCssClasses,
    arbitraryValues,
    files,
  };

  const diagnostics = evaluateRules(inventory, config, {
    definedTokens,
    ...(managedDocBlockRange ? { managedDocBlockRange } : {}),
    ignoredShadowClasses,
    ignoredGodViewFiles,
    ignoredStateSoupFiles,
    expectCssEntry,
    brokenAssets,
  });
  const contextMarkdown = renderContextMarkdown(inventory, diagnostics, config);

  return { inventory, diagnostics, contextMarkdown };
}
