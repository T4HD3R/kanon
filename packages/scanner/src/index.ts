import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import {
  getBuiltinCanon,
  loadLockedCanonFromRepo,
  loadShellLockFile,
  verifyLockedShells,
} from "@kanon-ui/compiler";
import {
  type ArbitraryValueRecord,
  AssetManifestSchema,
  type CachedFileMeta,
  type CanonManifest,
  ComponentsJsonSchema,
  type CustomCssClassRecord,
  type Diagnostic,
  type InvalidIgnoreRecord,
  type Inventory,
  KANON_PATHS,
  type KanonConfig,
  KanonError,
  type PrimitiveKind,
  type PrimitiveRecord,
  type SourceLocation,
  type TokenReferenceRecord,
  type TokenUtilityUsageRecord,
  type UndefinedUtilityRecord,
} from "@kanon-ui/core";
import { glob } from "tinyglobby";
import { type BrokenAssetFinding, evaluateRules, matchShadowPrimitive } from "./check.js";
import {
  type FileScanContribution,
  type LocatedMatch,
  type PrimitiveScanResult,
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
  inferRepositorySurface,
  type RunAutopsyOptions,
  renderAutopsyMarkdown,
  renderAutopsySvg,
  renderAutopsyTerminalCard,
  runAutopsy,
} from "./autopsy.js";
export {
  applyBaseline,
  type BaselineDiff,
  type BaselineOptions,
  createBaseline,
} from "./baseline.js";
export {
  type CachedFileEntry,
  type IncrementalScanOptions,
  type IncrementalScanResult,
  scanRepositoryIncremental,
} from "./cache.js";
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
export { evaluateV2Rules, type V2EvaluateContext } from "./v2-rules.js";

export interface ScanResult {
  inventory: Inventory;
  diagnostics: Diagnostic[];
  contextMarkdown: string;
}

export interface ScanRepositoryOptions {
  /** Override whether a missing `config.cssEntry` should emit `kanon/missing-css-entry`. */
  expectCssEntry?: boolean | undefined;
  /** Internal hook used by `scanRepositoryIncremental` to reuse unchanged file AST results. */
  resolveCachedFile?:
    | ((
        relPath: string,
        absPath: string,
        primitivesSignature: string,
      ) =>
        | { hit: FileScanContribution }
        | { missSource: string; cacheMeta: CachedFileMeta }
        | undefined)
    | undefined;
  /** Internal hook used by `scanRepositoryIncremental` to persist newly scanned file AST results. */
  recordScannedFile?:
    | ((
        relPath: string,
        absPath: string,
        contribution: FileScanContribution,
        precomputedMeta?: CachedFileMeta,
        sourceText?: string,
      ) => void)
    | undefined;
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

function resolveActiveCanonManifest(
  absCwd: string,
  workspaceRoot: string,
  config: KanonConfig,
): CanonManifest | undefined {
  const locked = loadLockedCanonFromRepo(absCwd, workspaceRoot);
  if (locked) {
    return locked;
  }
  if (config.canon) {
    return getBuiltinCanon(config.canon);
  }
  return undefined;
}

async function scanComponentDirRecords(
  rootDir: string,
  workspaceRoot: string,
  dirAbs: string,
  kind: PrimitiveKind,
  config: KanonConfig,
): Promise<{
  results: PrimitiveScanResult[];
  records: PrimitiveRecord[];
  exportToStem: Map<string, string>;
}> {
  if (!isWithinOrEqualDirectory(workspaceRoot, dirAbs) || !existsSync(dirAbs)) {
    return { results: [], records: [], exportToStem: new Map() };
  }
  const paths = (
    await glob(["**/*.{ts,tsx,js,jsx}"], {
      cwd: dirAbs,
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
  ).filter((absPath) => isWithinDirectory(workspaceRoot, absPath));

  const results = paths.toSorted().map((absPath) => scanPrimitiveFile(rootDir, absPath, kind));
  const records: PrimitiveRecord[] = [];
  const exportToStem = new Map<string, string>();

  for (const r of results) {
    if (!r.record) {
      continue;
    }
    r.record.importSpecifier = resolvePrimitiveImportPath(r.record.file, config);
    records.push(r.record);
    for (const expName of r.record.exports) {
      if (!exportToStem.has(expName)) {
        exportToStem.set(expName, r.record.name);
      }
    }
  }

  return { results, records, exportToStem };
}

/**
 * Scans a frontend repository using tinyglobby + oxc-parser + lightningcss
 * and evaluates deterministic Kanon engineering + v2 Surface Physics / Anti-Slop rules.
 */
export async function scanRepository(
  cwd: string,
  config: KanonConfig,
  options?: ScanRepositoryOptions,
): Promise<ScanResult> {
  const start = performance.now();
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
  const shellDirAbs = path.resolve(rootDir, config.shellDir);
  const shellDirNorm = config.shellDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const compositeDirsAbs = config.compositeDirs.map((d) => path.resolve(rootDir, d));

  // 1. Scan CSS entry graph via LightningCSS
  const cssResult = scanCssGraph(rootDir, [config.cssEntry, ...config.cssEntries], workspaceRoot);
  const hasCss = cssResult.cssFiles.length > 0;
  const definedTokens = new Set<string>(cssResult.definedTokens);
  const tokenReferences: TokenReferenceRecord[] = [...cssResult.tokenReferences];
  const invalidIgnores: InvalidIgnoreRecord[] = [...cssResult.invalidIgnores];

  // 2. Scan DESIGN.md once (if present and inside workspace boundary)
  const docAbsPath = path.resolve(rootDir, config.designDoc);
  const hasDoc = isWithinDirectory(workspaceRoot, docAbsPath) && isExistingFile(docAbsPath);
  const docText = hasDoc ? readFileSync(docAbsPath, "utf8") : undefined;
  const docTokens =
    hasDoc && docText !== undefined ? scanDesignDoc(docAbsPath, config.designDoc, docText) : [];
  const managedDocBlockRange =
    hasDoc && docText !== undefined ? getManagedTokenBlockLineRange(docText) : undefined;

  // 3. Scan installed UI primitives, Surface AppShells, and Composites
  const primScan = await scanComponentDirRecords(
    rootDir,
    workspaceRoot,
    uiDirAbs,
    "primitive",
    config,
  );
  const shellScan =
    normalizeFsPath(shellDirAbs) !== normalizeFsPath(uiDirAbs)
      ? await scanComponentDirRecords(rootDir, workspaceRoot, shellDirAbs, "shell", config)
      : { results: [], records: [], exportToStem: new Map<string, string>() };

  const compositeResults: PrimitiveScanResult[] = [];
  const composites: PrimitiveRecord[] = [];
  const exportToComposite = new Map<string, string>();
  const distinctCompositeDirs = compositeDirsAbs.filter(
    (compDirAbs) =>
      normalizeFsPath(compDirAbs) !== normalizeFsPath(uiDirAbs) &&
      normalizeFsPath(compDirAbs) !== normalizeFsPath(shellDirAbs),
  );
  const compositeScans = await Promise.all(
    distinctCompositeDirs.map((compDirAbs) =>
      scanComponentDirRecords(rootDir, workspaceRoot, compDirAbs, "composite", config),
    ),
  );
  for (const cScan of compositeScans) {
    compositeResults.push(...cScan.results);
    composites.push(...cScan.records);
    for (const [k, v] of cScan.exportToStem) {
      if (!exportToComposite.has(k)) {
        exportToComposite.set(k, v);
      }
    }
  }

  const primitiveResults = primScan.results;
  const primitives = primScan.records;
  const shells = shellScan.records;
  const primitiveResultByName = new Map<string, PrimitiveScanResult>();
  for (const r of primitiveResults) {
    if (r.record) {
      primitiveResultByName.set(r.record.name, r);
    }
  }

  // Only aggregate tokens/refs from `uiDir` and `shellDir` here; `compositeDirs` files remain in
  // `sourcePaths` below so they receive full v1/v2 scanning AND count toward UI primitive usage.
  for (const r of [...primitiveResults, ...shellScan.results]) {
    for (const tok of r.definedInlineTokens) {
      definedTokens.add(tok);
    }
    tokenReferences.push(...r.tokenReferences);
    invalidIgnores.push(...r.invalidIgnores);
  }

  const primitiveByName = new Map(primitives.map((p) => [p.name, p]));
  const knownPrimitiveNames = new Set(primitiveByName.keys());
  const knownShellNames = new Set(shells.map((s) => s.name));
  const knownCompositeNames = new Set(composites.map((c) => c.name));

  // 4. Resolve active Canon & Shell Lock context
  const activeCanon = resolveActiveCanonManifest(absCwd, workspaceRoot, config);
  const lockFile = loadShellLockFile(absCwd, workspaceRoot);
  const shellViolations = verifyLockedShells(rootDir, lockFile, workspaceRoot);

  // 5. Build import context and resolve inter-primitive dependencies
  const pathAliases = loadPathAliases(rootDir);
  const uiImportCtx: UiImportContext = {
    rootDir,
    uiDirAbs,
    uiDirNorm,
    uiImportAliases: config.uiImportAliases,
    pathAliases,
    knownPrimitives: knownPrimitiveNames,
    exportToPrimitive: primScan.exportToStem,
    primitiveByName,
    shellDirAbs,
    shellDirNorm,
    knownShells: knownShellNames,
    exportToShell: shellScan.exportToStem,
    compositeDirsAbs,
    knownComposites: knownCompositeNames,
    exportToComposite,
    routeDirPrefixes: config.routeDirs,
    maxNestedCardDepth: activeCanon?.spatial.maxBorderedCardNestingDepth ?? 1,
    maxSizesPerComponent: activeCanon?.typography.maxSizesPerComponent ?? 4,
  };

  const primitivesSignature = createHash("sha256")
    .update(
      JSON.stringify({
        prims: primitives.map((p) => [
          p.name,
          p.file,
          p.dialect,
          p.exports,
          p.variants,
          p.componentVariants,
        ]),
        shells: shells.map((s) => [s.name, s.file, s.exports, s.slots]),
        composites: composites.map((c) => [c.name, c.file, c.exports]),
        pathAliases,
        maxDepth: uiImportCtx.maxNestedCardDepth,
        maxSizes: uiImportCtx.maxSizesPerComponent,
      }),
    )
    .digest("hex")
    .slice(0, 24);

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

  // 6. Scan application source files (excluding UI primitives and AppShells, while keeping `compositeDirs`
  // scanned as application code so composites get full rule coverage and their UI imports count as usages).
  const ignorePatterns = [...config.exclude];
  if (!uiDirNorm.startsWith("..")) {
    ignorePatterns.push(`${uiDirNorm}/**`);
  }
  if (!shellDirNorm.startsWith("..")) {
    ignorePatterns.push(`${shellDirNorm}/**`);
  }

  const rawSourcePaths = await glob(config.include, {
    cwd: rootDir,
    absolute: true,
    followSymbolicLinks: false,
    ignore: ignorePatterns,
  });

  const excludedDirKeys = [normalizeFsPath(uiDirAbs), normalizeFsPath(shellDirAbs)];
  const sourcePaths = rawSourcePaths.filter((absPath) => {
    if (!isWithinDirectory(workspaceRoot, absPath)) {
      return false;
    }
    const resolved = normalizeFsPath(absPath);
    return !excludedDirKeys.some(
      (dirKey) => resolved === dirKey || resolved.startsWith(`${dirKey}${path.sep}`),
    );
  });

  const files = [];
  const appImporters = new Map<string, Set<string>>();
  // Trace UI primitives imported by AppShells so shell-only primitives are never falsely marked unused
  for (const shRes of shellScan.results) {
    const shFile = shRes.record?.file ?? shRes.relPath;
    const deps = resolvePrimitiveInternalImports(
      shRes.rawImports,
      shRes.rawReExports,
      shRes.absPath,
      "",
      uiImportCtx,
    );
    for (const depName of deps) {
      const set = appImporters.get(depName) ?? new Set<string>();
      set.add(shFile);
      appImporters.set(depName, set);
    }
  }
  const shellImporters = new Map<string, Set<string>>();
  const compositeImporters = new Map<string, Set<string>>();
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
    tokens: readonly LocatedMatch[],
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

  for (const compRes of [...primitiveResults, ...shellScan.results]) {
    inspectUtilityClassTokens(compRes.relPath, compRes.classTokens, false);
  }

  for (const absPath of sourcePaths.toSorted()) {
    const relPath = path.relative(rootDir, absPath).replace(/\\/g, "/");
    let contribution: FileScanContribution;
    const cacheLookup = options?.resolveCachedFile?.(relPath, absPath, primitivesSignature);
    if (cacheLookup && "hit" in cacheLookup) {
      contribution = cacheLookup.hit;
    } else if (cacheLookup && "missSource" in cacheLookup) {
      contribution = scanSourceFile(absPath, uiImportCtx, {
        source: cacheLookup.missSource,
        cacheMeta: cacheLookup.cacheMeta,
      });
      options?.recordScannedFile?.(
        relPath,
        absPath,
        contribution,
        cacheLookup.cacheMeta,
        cacheLookup.missSource,
      );
    } else {
      const freshSource = readFileSync(absPath, "utf8");
      contribution = scanSourceFile(absPath, uiImportCtx, { source: freshSource });
      options?.recordScannedFile?.(relPath, absPath, contribution, undefined, freshSource);
    }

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
    for (const shName of contribution.record.shellImports ?? []) {
      const set = shellImporters.get(shName) ?? new Set<string>();
      set.add(contribution.record.file);
      shellImporters.set(shName, set);
    }
    for (const compName of contribution.record.compositeImports ?? []) {
      const set = compositeImporters.get(compName) ?? new Set<string>();
      set.add(contribution.record.file);
      compositeImporters.set(compName, set);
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

  // 7. Resolve transitive primitive reachability from application code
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

  for (const sh of shells) {
    const directFiles = shellImporters.get(sh.name) ?? new Set<string>();
    sh.usageCount = directFiles.size;
    if (directFiles.size > 0) {
      sh.importers = [...directFiles].toSorted();
    }
  }

  for (const comp of composites) {
    const directFiles = compositeImporters.get(comp.name) ?? new Set<string>();
    comp.usageCount = directFiles.size;
    if (directFiles.size > 0) {
      comp.importers = [...directFiles].toSorted();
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
    ...(composites.length > 0 ? { composites } : {}),
    ...(shells.length > 0 ? { shells } : {}),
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
    v2Context: {
      activeCanon,
      lockedShells: lockFile?.shells,
      shellViolations,
    },
  });
  const contextMarkdown = renderContextMarkdown(inventory, diagnostics, config);

  return { inventory, diagnostics, contextMarkdown };
}
