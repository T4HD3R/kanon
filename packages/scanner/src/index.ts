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
  type InvalidIgnoreRecord,
  type Inventory,
  KANON_PATHS,
  type KanonConfig,
  KanonError,
  type PrimitiveRecord,
  type SourceLocation,
  type TokenReferenceRecord,
  type TokenUtilityUsageRecord,
  type UndefinedUtilityRecord,
} from "@kanon-ui/core";
import { glob } from "tinyglobby";
import { type BrokenAssetFinding, evaluateRules, matchShadowPrimitive } from "./check.js";
import {
  resolvePrimitiveInternalImports,
  scanPrimitiveFile,
  scanSourceFile,
  type UiImportContext,
} from "./code-scanner.js";
import {
  findWorkspaceRoot,
  isWithinDirectory,
  isWithinOrEqualDirectory,
  loadPathAliases,
  resolveRealPath,
} from "./config-discovery.js";
import { renderContextMarkdown, resolvePrimitiveImportPath } from "./context-renderer.js";
import { scanCssGraph } from "./css-scanner.js";
import { scanDesignDoc } from "./doc-scanner.js";
import { getManagedTokenBlockLineRange } from "./doc-sync.js";
import { checkUndefinedThemeUtility, resolveUtilityThemeTokens } from "./tailwind-theme.js";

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
  // Always derive the trust boundary from the caller-supplied `cwd`, never from untrusted `config.root`
  const absCwd = path.resolve(cwd);
  const workspaceRoot = findWorkspaceRoot(absCwd);
  const rootDir = path.resolve(absCwd, config.root);
  if (!isWithinOrEqualDirectory(workspaceRoot, rootDir)) {
    throw new KanonError(
      "KANON_INVALID_CONFIG",
      `Configured root "${config.root}" resolves outside repository boundary "${resolveRealPath(workspaceRoot)}".`,
      { hint: 'Set "root" in .kanon/config.json to a relative directory inside this workspace.' },
    );
  }
  const uiDirAbs = path.resolve(rootDir, config.uiDir);
  const uiDirNorm = config.uiDir.replace(/\\/g, "/").replace(/\/+$/, "");

  // 1. Scan CSS entry graph (entry + extra entries + recursive local/package @imports) via LightningCSS
  const cssResult = scanCssGraph(rootDir, [config.cssEntry, ...config.cssEntries], workspaceRoot);
  const hasCss = cssResult.cssFiles.length > 0;
  const definedTokens = new Set<string>(cssResult.definedTokens);
  const tokenReferences: TokenReferenceRecord[] = [...cssResult.tokenReferences];
  const invalidIgnores: InvalidIgnoreRecord[] = [...cssResult.invalidIgnores];

  // 2. Scan DESIGN.md once (if present and inside workspace boundary) for doc-to-code token drift checks
  const docAbsPath = path.resolve(rootDir, config.designDoc);
  const hasDoc = isWithinDirectory(workspaceRoot, docAbsPath) && isExistingFile(docAbsPath);
  const docText = hasDoc ? readFileSync(docAbsPath, "utf8") : undefined;
  const docTokens =
    hasDoc && docText !== undefined ? scanDesignDoc(docAbsPath, config.designDoc, docText) : [];
  const managedDocBlockRange =
    hasDoc && docText !== undefined ? getManagedTokenBlockLineRange(docText) : undefined;

  // 3. Scan installed UI primitives in a single oxc-parser pass (no symlink escapes, no barrel index.*)
  const primitivePaths =
    isWithinOrEqualDirectory(workspaceRoot, uiDirAbs) && existsSync(uiDirAbs)
      ? (
          await glob(["**/*.{ts,tsx,js,jsx}"], {
            cwd: uiDirAbs,
            absolute: true,
            followSymbolicLinks: false,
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
        ).filter((absPath) => isWithinDirectory(workspaceRoot, absPath))
      : [];

  const primitiveResults = primitivePaths
    .toSorted()
    .map((absPath) => scanPrimitiveFile(rootDir, absPath));
  const primitives: PrimitiveRecord[] = [];
  const primitiveResultByName = new Map<string, (typeof primitiveResults)[number]>();
  const exportToPrimitive = new Map<string, string>();
  for (const r of primitiveResults) {
    for (const tok of r.definedInlineTokens) {
      definedTokens.add(tok);
    }
    tokenReferences.push(...r.tokenReferences);
    invalidIgnores.push(...r.invalidIgnores);
    if (!r.record) {
      continue;
    }
    r.record.importSpecifier = resolvePrimitiveImportPath(r.record.file, config);
    primitives.push(r.record);
    primitiveResultByName.set(r.record.name, r);
    for (const expName of r.record.exports) {
      if (!exportToPrimitive.has(expName)) {
        exportToPrimitive.set(expName, r.record.name);
      }
    }
  }
  const primitiveByName = new Map(primitives.map((p) => [p.name, p]));
  const knownPrimitiveNames = new Set(primitiveByName.keys());

  // 4. Build import context and resolve inter-primitive dependencies from pass-1 AST imports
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

  const primitiveDeps = new Map<string, string[]>();
  const internalImporters = new Map<string, Set<string>>();
  for (const prim of primitives) {
    const scanRes = primitiveResultByName.get(prim.name);
    if (!scanRes) {
      continue;
    }
    const deps = resolvePrimitiveInternalImports(
      scanRes.rawImports,
      scanRes.rawReExports,
      scanRes.absPath,
      prim.name,
      uiImportCtx,
    );
    primitiveDeps.set(prim.name, deps);
    for (const depName of deps) {
      const set = internalImporters.get(depName) ?? new Set<string>();
      set.add(prim.file);
      internalImporters.set(depName, set);
    }
  }

  // 5. Scan application source files (excluding UI primitives directory and external symlinks)
  const ignorePatterns = [...config.exclude];
  if (!uiDirNorm.startsWith("..")) {
    ignorePatterns.push(`${uiDirNorm}/**`);
  }

  const rawSourcePaths = await glob(config.include, {
    cwd: rootDir,
    absolute: true,
    followSymbolicLinks: false,
    ignore: ignorePatterns,
  });

  const uiDirKey = normalizeFsPath(uiDirAbs);
  const uiDirPrefix = `${uiDirKey}${path.sep}`;
  const sourcePaths = rawSourcePaths.filter((absPath) => {
    if (!isWithinDirectory(workspaceRoot, absPath)) {
      return false;
    }
    const resolved = normalizeFsPath(absPath);
    return resolved !== uiDirKey && !resolved.startsWith(uiDirPrefix);
  });

  const files = [];
  const appImporters = new Map<string, Set<string>>();
  const arbitraryMap = new Map<string, { files: Set<string>; locations: SourceLocation[] }>();
  const customClassLocations = new Map<string, SourceLocation[]>();
  const ignoredGodViewFiles = new Set<string>();
  const ignoredStateSoupFiles = new Set<string>();

  const tokenUtilityMap = new Map<
    string,
    {
      count: number;
      utilities: Set<string>;
      files: Map<string, { count: number; utilities: Set<string>; lines: Set<number> }>;
    }
  >();
  const undefinedUtilityMap = new Map<
    string,
    {
      utility: string;
      expectedToken: string;
      candidateTokens: string[];
      namespace: string;
      file: string;
      locations: SourceLocation[];
    }
  >();

  const shouldCheckUndefinedUtilities =
    hasCss && (cssResult.importsTailwind || cssResult.themeTokens.size > 0);

  const recordTokenUtility = (tokenName: string, utility: string, file: string, line: number) => {
    let entry = tokenUtilityMap.get(tokenName);
    if (!entry) {
      entry = { count: 0, utilities: new Set(), files: new Map() };
      tokenUtilityMap.set(tokenName, entry);
    }
    entry.count += 1;
    entry.utilities.add(utility);
    let fileEntry = entry.files.get(file);
    if (!fileEntry) {
      fileEntry = { count: 0, utilities: new Set(), lines: new Set() };
      entry.files.set(file, fileEntry);
    }
    fileEntry.count += 1;
    fileEntry.utilities.add(utility);
    fileEntry.lines.add(line);
  };

  const inspectUtilityClassTokens = (
    relFile: string,
    tokens: ReadonlyArray<{
      value: string;
      line: number;
      column: number;
      endLine: number;
      endColumn: number;
      ignoredShadowUi?: boolean;
      ignoredUndefinedUtility?: boolean;
    }>,
    collectShadowCustomClasses: boolean,
  ) => {
    for (const tok of tokens) {
      if (
        collectShadowCustomClasses &&
        !tok.ignoredShadowUi &&
        cssResult.customClasses.has(tok.value)
      ) {
        const list = customClassLocations.get(tok.value) ?? [];
        list.push({
          file: relFile,
          line: tok.line,
          column: tok.column,
          endLine: tok.endLine,
          endColumn: tok.endColumn,
        });
        customClassLocations.set(tok.value, list);
      }

      if (cssResult.themeTokens.size > 0) {
        const resolvedUtil = resolveUtilityThemeTokens(tok.value, cssResult.themeTokens);
        if (resolvedUtil) {
          for (const themeTok of resolvedUtil.themeTokens) {
            recordTokenUtility(themeTok, resolvedUtil.utility, relFile, tok.line);
            const aliasedTargets = cssResult.themeAliases.get(themeTok);
            if (aliasedTargets) {
              for (const underlying of aliasedTargets) {
                recordTokenUtility(underlying, resolvedUtil.utility, relFile, tok.line);
              }
            }
          }
        }
      }

      if (shouldCheckUndefinedUtilities && !tok.ignoredUndefinedUtility) {
        const undef = checkUndefinedThemeUtility(
          tok.value,
          cssResult.themeTokens,
          cssResult.knownCssClasses,
          cssResult.knownUtilityPrefixes,
        );
        if (undef) {
          const key = `${relFile}::${undef.utility}`;
          let bucket = undefinedUtilityMap.get(key);
          if (!bucket) {
            bucket = {
              utility: undef.utility,
              expectedToken: undef.expectedToken,
              candidateTokens: undef.candidateTokens,
              namespace: undef.namespace,
              file: relFile,
              locations: [],
            };
            undefinedUtilityMap.set(key, bucket);
          }
          bucket.locations.push({
            file: relFile,
            line: tok.line,
            column: tok.column,
            endLine: tok.endLine,
            endColumn: tok.endColumn,
          });
        }
      }
    }
  };

  // Include UI primitive files in `@theme` utility usage tracking (`inspect --<token>`) and undefined-utility checks
  for (const primRes of primitiveResults) {
    inspectUtilityClassTokens(primRes.relPath, primRes.classTokens, false);
  }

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
    invalidIgnores.push(...contribution.invalidIgnores);

    for (const primName of contribution.record.uiImports) {
      const set = appImporters.get(primName) ?? new Set<string>();
      set.add(contribution.record.file);
      appImporters.set(primName, set);
    }

    for (const arb of contribution.arbitraryValues) {
      const entry = arbitraryMap.get(arb.value) ?? {
        files: new Set<string>(),
        locations: [],
      };
      entry.files.add(contribution.record.file);
      entry.locations.push({
        file: contribution.record.file,
        line: arb.line,
        column: arb.column,
        endLine: arb.endLine,
        endColumn: arb.endColumn,
      });
      arbitraryMap.set(arb.value, entry);
    }

    inspectUtilityClassTokens(contribution.record.file, contribution.classTokens, true);
  }

  // 6. Resolve transitive primitive reachability from application code
  const reachablePrimitives = new Set<string>();
  const queue: string[] = [];
  for (const [primName, importers] of appImporters) {
    if (importers.size > 0 && knownPrimitiveNames.has(primName)) {
      reachablePrimitives.add(primName);
      queue.push(primName);
    }
  }
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) {
      continue;
    }
    for (const dep of primitiveDeps.get(current) ?? []) {
      if (!reachablePrimitives.has(dep) && knownPrimitiveNames.has(dep)) {
        reachablePrimitives.add(dep);
        queue.push(dep);
      }
    }
  }

  const reachablePrimitiveFiles = new Set<string>();
  for (const name of reachablePrimitives) {
    const prim = primitiveByName.get(name);
    if (prim) {
      reachablePrimitiveFiles.add(prim.file);
    }
  }

  for (const prim of primitives) {
    const directFiles = appImporters.get(prim.name) ?? new Set<string>();
    const uiFiles = internalImporters.get(prim.name) ?? new Set<string>();
    const allImporterFiles = [...new Set([...directFiles, ...uiFiles])].toSorted();
    if (allImporterFiles.length > 0) {
      prim.importers = allImporterFiles;
    }
    if (reachablePrimitives.has(prim.name)) {
      const reachableUiCount = [...uiFiles].filter((f) => reachablePrimitiveFiles.has(f)).length;
      prim.usageCount = directFiles.size + reachableUiCount;
    } else {
      prim.usageCount = 0;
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
        column: decl.column,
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

  const tokenUtilityUsages: TokenUtilityUsageRecord[] = [...tokenUtilityMap.entries()]
    .map(([token, meta]) => ({
      token,
      count: meta.count,
      utilities: [...meta.utilities].toSorted(),
      files: [...meta.files.entries()]
        .map(([file, fMeta]) => ({
          file,
          count: fMeta.count,
          utilities: [...fMeta.utilities].toSorted(),
          lines: [...fMeta.lines].toSorted((a, b) => a - b),
        }))
        .toSorted((a, b) => b.count - a.count || a.file.localeCompare(b.file)),
    }))
    .toSorted((a, b) => b.count - a.count || a.token.localeCompare(b.token));

  const undefinedUtilities: UndefinedUtilityRecord[] = [...undefinedUtilityMap.values()]
    .map((bucket) => {
      const first = bucket.locations[0];
      const rec: UndefinedUtilityRecord = {
        utility: bucket.utility,
        expectedToken: bucket.expectedToken,
        candidateTokens: bucket.candidateTokens,
        namespace: bucket.namespace,
        file: bucket.file,
        line: first?.line ?? 1,
        locations: bucket.locations,
      };
      if (first?.column !== undefined) rec.column = first.column;
      if (first?.endLine !== undefined) rec.endLine = first.endLine;
      if (first?.endColumn !== undefined) rec.endColumn = first.endColumn;
      return rec;
    })
    .toSorted(
      (a, b) =>
        a.file.localeCompare(b.file) || a.line - b.line || a.utility.localeCompare(b.utility),
    );

  const sortedInvalidIgnores = invalidIgnores.toSorted(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line,
  );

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
    ...(cssResult.primaryTokenFile ? { primaryTokenFile: cssResult.primaryTokenFile } : {}),
    ...(cssResult.primaryTokenBlock ? { primaryTokenBlock: cssResult.primaryTokenBlock } : {}),
    ...(hasDoc ? { designDoc: config.designDoc } : {}),
    primitives,
    cssTokens: cssResult.tokens,
    docTokens,
    tokenReferences,
    ...(tokenUtilityUsages.length > 0 ? { tokenUtilityUsages } : {}),
    ...(undefinedUtilities.length > 0 ? { undefinedUtilities } : {}),
    ...(sortedInvalidIgnores.length > 0 ? { invalidIgnores: sortedInvalidIgnores } : {}),
    customCssClasses,
    arbitraryValues,
    files,
  };

  const diagnostics = evaluateRules(inventory, config, {
    definedTokens,
    themeTokens: cssResult.themeTokens,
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
