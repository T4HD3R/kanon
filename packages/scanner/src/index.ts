import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type {
  ArbitraryValueRecord,
  CustomCssClassRecord,
  Diagnostic,
  Inventory,
  KanonConfig,
  SourceLocation,
  TokenReferenceRecord,
} from "@kanon/core";
import { glob } from "tinyglobby";
import { evaluateRules, matchShadowPrimitive } from "./check.js";
import { scanPrimitiveFile, scanSourceFile, type UiImportContext } from "./code-scanner.js";
import { loadPathAliases } from "./config-discovery.js";
import { renderContextMarkdown } from "./context-renderer.js";
import { scanCssGraph } from "./css-scanner.js";
import { scanDesignDoc } from "./doc-scanner.js";
import { getManagedTokenBlockLineRange } from "./doc-sync.js";

export { applyBaseline, type BaselineDiff, createBaseline } from "./baseline.js";
export { evaluateRules } from "./check.js";
export { type DiscoveredProjectConfig, discoverProjectConfig } from "./config-discovery.js";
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
export { renderSarifReport, type SarifLog } from "./sarif-reporter.js";

export interface ScanResult {
  inventory: Inventory;
  diagnostics: Diagnostic[];
  contextMarkdown: string;
}

/**
 * Scans a frontend repository using tinyglobby + oxc-parser + lightningcss
 * and evaluates deterministic Kanon rules. Fully read-only.
 */
export async function scanRepository(cwd: string, config: KanonConfig): Promise<ScanResult> {
  const start = performance.now();
  const rootDir = path.resolve(cwd, config.root);
  const uiDirAbs = path.resolve(rootDir, config.uiDir);
  const uiDirNorm = config.uiDir.replace(/\\/g, "/").replace(/\/+$/, "");

  // 1. Scan CSS entry graph (entry + extra entries + recursive local @imports) via LightningCSS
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

  const uiDirPrefix = `${uiDirAbs}${path.sep}`;
  const sourcePaths = rawSourcePaths.filter((absPath) => {
    const resolved = path.resolve(absPath);
    return resolved !== uiDirAbs && !resolved.startsWith(uiDirPrefix);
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

  const durationMs = Math.round((performance.now() - start) * 10) / 10;

  const effectiveCssEntry = cssResult.cssFiles.includes(config.cssEntry)
    ? config.cssEntry
    : (cssResult.cssFiles[0] ?? config.cssEntry);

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
  });
  const contextMarkdown = renderContextMarkdown(inventory, diagnostics, config);

  return { inventory, diagnostics, contextMarkdown };
}
