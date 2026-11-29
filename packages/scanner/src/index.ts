import { existsSync } from "node:fs";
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
import { scanPrimitiveFile, scanSourceFile } from "./code-scanner.js";
import { renderContextMarkdown } from "./context-renderer.js";
import { scanCssFile } from "./css-scanner.js";
import { scanDesignDoc } from "./doc-scanner.js";

export { applyBaseline, type BaselineDiff, createBaseline } from "./baseline.js";
export { evaluateRules } from "./check.js";
export { renderContextMarkdown } from "./context-renderer.js";
export { type HtmlReportInput, renderHtmlReport } from "./html-reporter.js";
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
  const uiDirNorm = config.uiDir.replace(/\\/g, "/").replace(/\/$/, "");

  // 1. Scan CSS entry tokens, custom classes, and var(--*) references via LightningCSS
  const cssAbsPath = path.resolve(rootDir, config.cssEntry);
  const hasCss = existsSync(cssAbsPath);
  const cssResult = hasCss
    ? scanCssFile(cssAbsPath, config.cssEntry)
    : {
        tokens: [],
        definedTokens: new Set<string>(),
        tokenReferences: [],
        customClassLines: new Map<string, number>(),
      };

  const definedTokens = new Set<string>(cssResult.definedTokens);
  const tokenReferences: TokenReferenceRecord[] = [...cssResult.tokenReferences];

  // 2. Scan DESIGN.md (if present) for doc-to-code token drift checks
  const docAbsPath = path.resolve(rootDir, config.designDoc);
  const hasDoc = existsSync(docAbsPath);
  const docTokens = hasDoc ? scanDesignDoc(docAbsPath, config.designDoc) : [];

  // 3. Scan installed UI primitives via tinyglobby + oxc-parser
  const primitivePaths = await glob([`${uiDirNorm}/**/*.{ts,tsx,js,jsx}`], {
    cwd: rootDir,
    absolute: true,
    ignore: ["**/*.test.*", "**/*.spec.*", "**/*.stories.*"],
  });

  const primitiveResults = primitivePaths
    .toSorted()
    .map((absPath) => scanPrimitiveFile(rootDir, absPath));
  const primitives = primitiveResults.map((r) => r.record);
  for (const r of primitiveResults) {
    for (const tok of r.definedInlineTokens) {
      definedTokens.add(tok);
    }
  }
  const primitiveByName = new Map(primitives.map((p) => [p.name, p]));
  const knownPrimitiveNames = new Set(primitiveByName.keys());

  // 4. Scan application source files (excluding UI primitives directory)
  const sourcePaths = await glob(config.include, {
    cwd: rootDir,
    absolute: true,
    ignore: [...config.exclude, `${uiDirNorm}/**`],
  });

  const files = [];
  const arbitraryMap = new Map<string, { files: Set<string>; locations: SourceLocation[] }>();
  const customClassLocations = new Map<string, SourceLocation[]>();

  for (const absPath of sourcePaths.toSorted()) {
    const contribution = scanSourceFile(rootDir, absPath, uiDirNorm, knownPrimitiveNames);
    files.push(contribution.record);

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
      if (cssResult.customClassLines.has(tok.value)) {
        const list = customClassLocations.get(tok.value) ?? [];
        list.push({ file: contribution.record.file, line: tok.line });
        customClassLocations.set(tok.value, list);
      }
    }
  }

  const customCssClasses: CustomCssClassRecord[] = [...cssResult.customClassLines.entries()]
    .map(([className, line]) => {
      const matchedPrimitive = matchShadowPrimitive(className, knownPrimitiveNames);
      const locations = customClassLocations.get(className) ?? [];
      const record: CustomCssClassRecord = {
        className,
        file: config.cssEntry,
        line,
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

  const inventory: Inventory = {
    version: 1,
    scannedAt: new Date().toISOString(),
    root: rootDir,
    durationMs,
    ...(hasCss ? { cssEntry: config.cssEntry } : {}),
    ...(hasDoc ? { designDoc: config.designDoc } : {}),
    primitives,
    cssTokens: cssResult.tokens,
    docTokens,
    tokenReferences,
    customCssClasses,
    arbitraryValues,
    files,
  };

  const diagnostics = evaluateRules(inventory, config, { definedTokens });
  const contextMarkdown = renderContextMarkdown(inventory, diagnostics);

  return { inventory, diagnostics, contextMarkdown };
}
