import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import type {
  CssTokenRecord,
  InvalidIgnoreRecord,
  SourceLocation,
  TokenBlockKind,
  TokenReferenceRecord,
} from "@kanon-ui/core";
import { type SelectorList, transform } from "lightningcss";
import { findWorkspaceRoot, resolveWorkspacePackageCss } from "./config-discovery.js";
import { type InlineIgnoreMap, isRuleIgnoredAtLine, parseInlineIgnoresDetailed } from "./ignore.js";
import {
  buildLineIndex,
  offsetToLine,
  spanToLocation,
  stripCommentsPreservingLines,
} from "./line-index.js";
import { filterThemeTokensWithResets, TAILWIND_V4_DEFAULT_THEME_TOKENS } from "./tailwind-theme.js";

interface CustomClassDeclaration {
  file: string;
  line: number;
  column: number;
  ignoredShadowUi: boolean;
}

export interface CssScanResult {
  /** All scanned CSS files in traversal order (entry + locally/workspace @imported stylesheets). */
  cssFiles: string[];
  /** True when the CSS graph imports Tailwind CSS (`@import "tailwindcss"` or `tailwindcss/theme`). */
  importsTailwind: boolean;
  /** CSS file holding the highest concentration of `:root` / `@theme` token definitions. */
  primaryTokenFile?: string;
  /** Dominant token block kind in `primaryTokenFile`. */
  primaryTokenBlock?: TokenBlockKind;
  tokens: CssTokenRecord[];
  /** All custom properties declared anywhere in the CSS graph (including Tailwind/package defaults). */
  definedTokens: Set<string>;
  /** Effective `@theme` custom properties (Tailwind defaults after resets + package/project `@theme`). */
  themeTokens: Set<string>;
  /** Map from `@theme` token name (e.g. `--color-primary`) to underlying var() targets (e.g. `--primary`). */
  themeAliases: Map<string, Set<string>>;
  /** All CSS class names and `@utility` names defined in local or imported package stylesheets. */
  knownCssClasses: Set<string>;
  /** Custom properties referenced via var(--x) without a fallback inside CSS. */
  tokenReferences: TokenReferenceRecord[];
  /** Custom class names mapped to their first 1-based declaration site in CSS. */
  customClasses: Map<string, CustomClassDeclaration>;
  /** Malformed inline kanon-ignore directives found in CSS files. */
  invalidIgnores: InvalidIgnoreRecord[];
}

function normalizeCssValue(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

function normalizeRelPath(rootDir: string, absPath: string): string {
  return path.relative(rootDir, absPath).replace(/\\/g, "/");
}

function isExistingFile(absPath: string): boolean {
  try {
    return statSync(absPath).isFile();
  } catch {
    return false;
  }
}

function normalizeVisitKey(absPath: string): string {
  const canonical = path.resolve(absPath);
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function collectClassNamesFromSelectors(
  selectors: SelectorList,
  relPath: string,
  line: number,
  column: number,
  ignores: InlineIgnoreMap,
  out: Map<string, CustomClassDeclaration>,
): void {
  const ignoredShadowUi = isRuleIgnoredAtLine(ignores, line, "kanon/shadow-ui");
  for (const selector of selectors) {
    for (const component of selector) {
      if (component.type === "class") {
        const existing = out.get(component.name);
        if (!existing) {
          out.set(component.name, {
            file: relPath,
            line: Math.max(1, line),
            column: Math.max(1, column),
            ignoredShadowUi,
          });
        } else if (ignoredShadowUi) {
          existing.ignoredShadowUi = true;
        }
      }
    }
  }
}

/**
 * Extracts `--custom-prop: value` declarations from a flat declaration list
 * (supporting both semicolon-terminated and final declarations before `}`).
 */
function extractCustomPropsWithLines(
  block: string,
  baseOffset: number,
  lineStarts: readonly number[],
): Array<{ name: string; value: string; line: number }> {
  const props: Array<{ name: string; value: string; line: number }> = [];
  const propRegex = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+?)(?:;|$)/g;
  for (const match of block.matchAll(propRegex)) {
    const name = match[1];
    const value = match[2];
    if (name && value && value.trim().length > 0) {
      const line = offsetToLine(lineStarts, baseOffset + (match.index ?? 0));
      props.push({ name, value: normalizeCssValue(value), line });
    }
  }
  return props;
}

function extractCssVarReferences(
  cleanedCss: string,
  relPath: string,
  lineStarts: readonly number[],
  ignores: InlineIgnoreMap,
): TokenReferenceRecord[] {
  const byToken = new Map<string, SourceLocation[]>();
  // Only flag var(--token) without a fallback value (comma) to avoid false positives on intentional fallbacks
  for (const match of cleanedCss.matchAll(/\bvar\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g)) {
    const token = match[1];
    if (token) {
      const startOffset = match.index ?? 0;
      const endOffset = startOffset + match[0].length;
      const loc = spanToLocation(relPath, lineStarts, startOffset, endOffset);
      if (isRuleIgnoredAtLine(ignores, loc.line, "kanon/undefined-token")) {
        continue;
      }
      const list = byToken.get(token) ?? [];
      list.push(loc);
      byToken.set(token, list);
    }
  }
  return [...byToken.entries()]
    .map(([token, locations]) => {
      const first = locations[0];
      const rec: TokenReferenceRecord = {
        token,
        file: relPath,
        line: first?.line ?? 1,
        lines: locations.map((l) => l.line),
        locations,
        count: locations.length,
      };
      if (first?.column !== undefined) rec.column = first.column;
      if (first?.endLine !== undefined) rec.endLine = first.endLine;
      if (first?.endColumn !== undefined) rec.endColumn = first.endColumn;
      return rec;
    })
    .toSorted((a, b) => a.line - b.line || a.token.localeCompare(b.token));
}

interface AtThemeInfo {
  /** Custom properties explicitly declared inside `@theme` (with value and 1-based line). */
  declared: Map<string, { line: number; value: string }>;
  /** Custom properties referenced via `var(--x)` inside `@theme` (do NOT count as declarations). */
  referenced: Set<string>;
  /** Map from declared `@theme` token -> `var(--target)` references on its RHS. */
  aliases: Map<string, Set<string>>;
  /** Reset namespace prefixes from `--<ns>-*: initial` or `--*: initial`. */
  resetNamespaces: Set<string>;
  inlineBlockCount: number;
  plainBlockCount: number;
}

function extractAtThemeProps(cleanedCss: string, lineStarts: readonly number[]): AtThemeInfo {
  const declared = new Map<string, { line: number; value: string }>();
  const referenced = new Set<string>();
  const aliases = new Map<string, Set<string>>();
  const resetNamespaces = new Set<string>();
  let inlineBlockCount = 0;
  let plainBlockCount = 0;

  const themeStartRegex = /@theme(?:\s+(?:inline|static|default|reference))*\s*\{/g;
  for (const match of cleanedCss.matchAll(themeStartRegex)) {
    if (/\binline\b/.test(match[0])) {
      inlineBlockCount += 1;
    } else {
      plainBlockCount += 1;
    }
    const startIdx = (match.index ?? 0) + match[0].length;
    let depth = 1;
    let cursor = startIdx;
    while (cursor < cleanedCss.length && depth > 0) {
      const ch = cleanedCss[cursor];
      if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
      }
      cursor += 1;
    }
    const body = cleanedCss.slice(startIdx, Math.max(startIdx, cursor - 1));

    // Honor Tailwind v4 namespace resets (`--color-*: initial;`, `--*: initial;`)
    for (const resetMatch of body.matchAll(/(--(?:[a-zA-Z0-9_-]+-)?)?\*\s*:\s*initial\b/g)) {
      const prefix = resetMatch[1];
      if (prefix && prefix.startsWith("--")) {
        resetNamespaces.add(prefix);
      }
    }

    for (const prop of extractCustomPropsWithLines(body, startIdx, lineStarts)) {
      if (prop.value === "initial") {
        continue;
      }
      declared.set(prop.name, { line: prop.line, value: prop.value });
      for (const varRef of prop.value.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
        const refName = varRef[1];
        if (refName) {
          referenced.add(refName);
          const targets = aliases.get(prop.name) ?? new Set<string>();
          targets.add(refName);
          aliases.set(prop.name, targets);
        }
      }
    }
  }
  return { declared, referenced, aliases, resetNamespaces, inlineBlockCount, plainBlockCount };
}

function extractAtUtilityNames(cleanedCss: string): string[] {
  const names: string[] = [];
  for (const match of cleanedCss.matchAll(/@utility\s+([a-zA-Z0-9_-]+)\s*\{/g)) {
    if (match[1]) {
      names.push(match[1]);
    }
  }
  return names;
}

function getFinalCompoundSelector(selectorPart: string): string {
  // Split outside brackets/parentheses on combinators (` `, `>`, `+`, `~`) so descendant rules
  // like `html .sidebar` or `.dark .card` inspect only `.sidebar` / `.card`, not `html` / `.dark`.
  let bracketDepth = 0;
  let parenDepth = 0;
  let quote: '"' | "'" | undefined;
  let lastSplit = 0;

  for (let i = 0; i < selectorPart.length; i += 1) {
    const ch = selectorPart[i] ?? "";
    if (quote) {
      if (ch === "\\" && i + 1 < selectorPart.length) {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = undefined;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
    } else if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (bracketDepth === 0 && parenDepth === 0 && /[\s>+~]/.test(ch)) {
      lastSplit = i + 1;
    }
  }

  return selectorPart.slice(lastSplit).trim();
}

function selectorTextMatchesRoot(selectorHeader: string): boolean {
  if (selectorHeader.trim().startsWith("@")) {
    return false;
  }
  return selectorHeader.split(",").some((part) => {
    const finalCompound = getFinalCompoundSelector(part.trim());
    if (!finalCompound || /:not\([^)]*(?::root|:host|html)[^)]*\)/.test(finalCompound)) {
      return false;
    }
    return (
      /(?:^|[.#[:]):(?:root|host)(?=$|[.#[:])/.test(finalCompound) ||
      /^html(?=$|[.#[:])/.test(finalCompound) ||
      /\[data-(?:theme|mode)=["']?light["']?\]/i.test(finalCompound)
    );
  });
}

function selectorTextMatchesDark(selectorHeader: string): boolean {
  if (selectorHeader.trim().startsWith("@")) {
    return false;
  }
  return selectorHeader.split(",").some((part) => {
    const finalCompound = getFinalCompoundSelector(part.trim());
    if (!finalCompound || /:not\([^)]*\.dark[^)]*\)/.test(finalCompound)) {
      return false;
    }
    return (
      /(?:^|&|[a-zA-Z0-9_:*\]])\.dark(?=$|[.#[:])/.test(finalCompound) ||
      /\[data-(?:theme|mode)=["']?dark["']?\]/i.test(finalCompound)
    );
  });
}

function ancestorIsDarkMedia(header: string): boolean {
  return /@media\b[^;]*prefers-color-scheme\s*:\s*dark/i.test(header);
}

function isDarkRootBlock(selector: string, ancestors: readonly string[]): boolean {
  if (selectorTextMatchesDark(selector)) {
    return true;
  }
  const hasDarkAncestor = ancestors.some(
    (a) => ancestorIsDarkMedia(a) || selectorTextMatchesDark(a),
  );
  return hasDarkAncestor && selectorTextMatchesRoot(selector);
}

function isLightRootBlock(selector: string, ancestors: readonly string[]): boolean {
  if (isDarkRootBlock(selector, ancestors)) {
    return false;
  }
  if (!selectorTextMatchesRoot(selector)) {
    return false;
  }
  // Only allow transparent at-rule wrappers (e.g. `@layer base`, `@supports`, light `@media`)
  return ancestors.every((a) => {
    const trimmed = a.trim();
    return trimmed.length === 0 || (trimmed.startsWith("@") && !ancestorIsDarkMedia(trimmed));
  });
}

interface ScopedCssBlock {
  selector: string;
  ancestors: string[];
  /** Direct declarations belonging only to this block (nested `{ ... }` sub-blocks stripped). */
  directSegments: Array<{ text: string; offset: number }>;
}

/**
 * Walks brace-balanced CSS blocks (string-aware) and collects each rule's selector,
 * enclosing ancestor headers (e.g. `@media (prefers-color-scheme: dark)`), and direct
 * declaration segments (excluding nested sub-rule bodies).
 */
function parseScopedCssBlocks(cleanedCss: string): ScopedCssBlock[] {
  const blocks: ScopedCssBlock[] = [];
  const stack: Array<{
    selector: string;
    ancestors: string[];
    directSegments: Array<{ text: string; offset: number }>;
    segStart: number;
  }> = [];

  let headerStart = 0;
  let quote: '"' | "'" | undefined;
  let escape = false;

  for (let i = 0; i < cleanedCss.length; i += 1) {
    const ch = cleanedCss[i] ?? "";

    if (quote) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === quote) {
        quote = undefined;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === "{") {
      const parent = stack[stack.length - 1];
      if (parent && headerStart > parent.segStart) {
        parent.directSegments.push({
          text: cleanedCss.slice(parent.segStart, headerStart),
          offset: parent.segStart,
        });
      }
      const selector = cleanedCss.slice(headerStart, i).trim();
      const ancestors = stack.map((frame) => frame.selector);
      stack.push({ selector, ancestors, directSegments: [], segStart: i + 1 });
      headerStart = i + 1;
      continue;
    }

    if (ch === "}") {
      const frame = stack.pop();
      if (frame) {
        if (i > frame.segStart) {
          frame.directSegments.push({
            text: cleanedCss.slice(frame.segStart, i),
            offset: frame.segStart,
          });
        }
        blocks.push({
          selector: frame.selector,
          ancestors: frame.ancestors,
          directSegments: frame.directSegments,
        });
      }
      const parent = stack[stack.length - 1];
      if (parent) {
        parent.segStart = i + 1;
      }
      headerStart = i + 1;
      continue;
    }

    if (ch === ";") {
      headerStart = i + 1;
    }
  }

  return blocks;
}

interface ExtractedCssImports {
  localAndWorkspacePaths: string[];
  importsTailwind: boolean;
  tailwindThemePath?: string;
}

function isTailwindThemeImport(specifier: string): boolean {
  return /^tailwindcss(?:\/(?:index|theme)(?:\.css)?)?$/.test(specifier);
}

function extractLocalCssImports(
  cleanedCss: string,
  currentAbsPath: string,
  workspaceRoot: string,
): ExtractedCssImports {
  const localAndWorkspacePaths: string[] = [];
  let importsTailwind = false;
  let tailwindThemePath: string | undefined;
  const dir = path.dirname(currentAbsPath);
  const req = createRequire(currentAbsPath);
  const importRegex = /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)')\s*\)?[^;]*;/g;

  for (const match of cleanedCss.matchAll(importRegex)) {
    const specifier = (match[1] ?? match[2] ?? "").trim();
    // Reject remote URLs, data URIs, and absolute filesystem paths
    if (
      !specifier ||
      /^(?:https?:|data:|\/\/)/.test(specifier) ||
      specifier.startsWith("/") ||
      path.isAbsolute(specifier) ||
      /^[a-zA-Z]:/.test(specifier)
    ) {
      continue;
    }

    if (isTailwindThemeImport(specifier)) {
      importsTailwind = true;
      if (!tailwindThemePath) {
        try {
          const resolvedTw = req.resolve("tailwindcss/theme.css");
          if (resolvedTw.toLowerCase().endsWith(".css") && isExistingFile(resolvedTw)) {
            tailwindThemePath = resolvedTw;
          }
        } catch {
          // Will fall back to built-in Tailwind v4 default theme snapshot
        }
      }
      continue;
    }

    if (specifier.startsWith("tailwindcss/")) {
      continue;
    }

    const localCandidates = specifier.toLowerCase().endsWith(".css")
      ? [path.resolve(dir, specifier)]
      : [path.resolve(dir, `${specifier}.css`)];

    const resolvedLocal = localCandidates.find(
      (cand) => cand.toLowerCase().endsWith(".css") && isExistingFile(cand),
    );
    if (resolvedLocal) {
      localAndWorkspacePaths.push(resolvedLocal);
      continue;
    }

    // Bare package CSS imports (e.g. `@acme/tokens/index.css`, `@radix-ui/colors/slate.css`)
    if (!specifier.startsWith(".")) {
      const pkgCandidates = specifier.toLowerCase().endsWith(".css")
        ? [specifier]
        : [specifier, `${specifier}.css`];
      let resolvedPkg: string | undefined;
      for (const spec of pkgCandidates) {
        try {
          const candidate = req.resolve(spec);
          if (candidate.toLowerCase().endsWith(".css") && isExistingFile(candidate)) {
            resolvedPkg = candidate;
            break;
          }
        } catch {
          // Ignore uninstalled or virtual CSS packages
        }
      }
      if (!resolvedPkg) {
        resolvedPkg = resolveWorkspacePackageCss(specifier, workspaceRoot);
      }
      if (resolvedPkg) {
        localAndWorkspacePaths.push(resolvedPkg);
      }
    }
  }

  return {
    localAndWorkspacePaths,
    importsTailwind,
    ...(tailwindThemePath ? { tailwindThemePath } : {}),
  };
}

interface SingleCssContribution {
  relPath: string;
  isNodeModules: boolean;
  tokens: CssTokenRecord[];
  definedTokens: Set<string>;
  themeDeclaredTokens: Set<string>;
  themeReferenced: Set<string>;
  themeAliases: Map<string, Set<string>>;
  resetNamespaces: Set<string>;
  utilityNames: string[];
  rootDeclCount: number;
  themeDeclCount: number;
  preferInlineTheme: boolean;
  tokenReferences: TokenReferenceRecord[];
  customClasses: Map<string, CustomClassDeclaration>;
  invalidIgnores: InvalidIgnoreRecord[];
}

function scanSingleCssFile(absPath: string, relPath: string): SingleCssContribution {
  const isNodeModules = absPath.split(path.sep).includes("node_modules");
  const cssText = readFileSync(absPath, "utf8");
  const { ignores, invalid } = parseInlineIgnoresDetailed(cssText);
  const cleanedCss = stripCommentsPreservingLines(cssText, false);
  const lineStarts = buildLineIndex(cleanedCss);
  const themeInfo = extractAtThemeProps(cleanedCss, lineStarts);
  const utilityNames = extractAtUtilityNames(cleanedCss);

  const tokenMap = new Map<string, CssTokenRecord>();
  const definedTokens = new Set<string>();
  const customClasses = new Map<string, CustomClassDeclaration>();
  let rootDeclCount = 0;

  const ensureToken = (name: string, line = 1): CssTokenRecord => {
    const existing = tokenMap.get(name);
    if (existing) {
      if (existing.line === 1 && line > 1) {
        existing.line = line;
      }
      return existing;
    }
    const created: CssTokenRecord = {
      name,
      file: relPath,
      line: Math.max(1, line),
      themeMapped: themeInfo.declared.has(name) || themeInfo.referenced.has(name),
    };
    tokenMap.set(name, created);
    return created;
  };

  // Use LightningCSS (Rust NAPI) for accurate selector class extraction
  transform({
    filename: absPath,
    code: Buffer.from(cssText),
    errorRecovery: true,
    visitor: {
      Rule: {
        style(rule) {
          const selectors = rule.value.selectors;
          // LightningCSS rule.value.loc.line/column are 0-based; normalize to 1-based
          const ruleLine = rule.value.loc.line + 1;
          const ruleColumn = rule.value.loc.column + 1;
          collectClassNamesFromSelectors(
            selectors,
            relPath,
            ruleLine,
            ruleColumn,
            ignores,
            customClasses,
          );

          const decls = rule.value.declarations?.declarations ?? [];
          for (const decl of decls) {
            if (decl.property === "custom" && decl.value.name.startsWith("--")) {
              definedTokens.add(decl.value.name);
            }
          }
          return undefined;
        },
      },
    },
  });

  // Extract raw CSS custom property values from brace-balanced :root and dark-theme blocks
  for (const block of parseScopedCssBlocks(cleanedCss)) {
    const isDark = isDarkRootBlock(block.selector, block.ancestors);
    const isRoot = !isDark && isLightRootBlock(block.selector, block.ancestors);
    for (const seg of block.directSegments) {
      for (const prop of extractCustomPropsWithLines(seg.text, seg.offset, lineStarts)) {
        if (prop.value === "initial") {
          continue;
        }
        definedTokens.add(prop.name);
        if (isDark) {
          const token = ensureToken(prop.name, prop.line);
          token.darkValue = prop.value;
        } else if (isRoot) {
          rootDeclCount += 1;
          const token = ensureToken(prop.name, prop.line);
          token.file = relPath;
          token.line = prop.line;
          token.lightValue = prop.value;
        }
      }
    }
  }

  for (const propMatch of cleanedCss.matchAll(/@property\s+(--[a-zA-Z0-9_-]+)/g)) {
    if (propMatch[1]) {
      definedTokens.add(propMatch[1]);
    }
  }

  const themeDeclaredTokens = new Set<string>();
  for (const [name, meta] of themeInfo.declared) {
    definedTokens.add(name);
    themeDeclaredTokens.add(name);
    const tok = ensureToken(name, meta.line);
    tok.themeMapped = true;
    if (!tok.lightValue && !/^var\(/i.test(meta.value)) {
      tok.file = relPath;
      tok.line = meta.line;
      tok.lightValue = meta.value;
    }
  }
  for (const refName of themeInfo.referenced) {
    const existing = tokenMap.get(refName);
    if (existing) {
      existing.themeMapped = true;
    }
  }

  customClasses.delete("dark");

  const invalidIgnores: InvalidIgnoreRecord[] = isNodeModules
    ? []
    : invalid.map((inv) => ({
        file: relPath,
        line: inv.line,
        column: inv.column,
        endLine: inv.line,
        endColumn: inv.endColumn,
        directive: inv.directive,
        reason: inv.reason,
      }));

  return {
    relPath,
    isNodeModules,
    tokens: [...tokenMap.values()],
    definedTokens,
    themeDeclaredTokens,
    themeReferenced: themeInfo.referenced,
    themeAliases: themeInfo.aliases,
    resetNamespaces: themeInfo.resetNamespaces,
    utilityNames,
    rootDeclCount,
    themeDeclCount: themeInfo.declared.size,
    preferInlineTheme: themeInfo.inlineBlockCount >= themeInfo.plainBlockCount,
    tokenReferences: isNodeModules
      ? []
      : extractCssVarReferences(cleanedCss, relPath, lineStarts, ignores),
    customClasses,
    invalidIgnores,
  };
}

/**
 * Recursively scans one or more CSS entry files and all locally/package `@import`ed stylesheets
 * using LightningCSS (Rust NAPI), preserving CSS cascade order and exact `file:line:column` sites.
 */
export function scanCssGraph(rootDir: string, entryRelPaths: readonly string[]): CssScanResult {
  const workspaceRoot = findWorkspaceRoot(rootDir);
  const visited = new Set<string>();
  const orderedFiles: string[] = [];
  let importsTailwind = false;
  let tailwindThemePath: string | undefined;

  const visit = (absPath: string) => {
    const canonical = path.resolve(absPath);
    const visitKey = normalizeVisitKey(canonical);
    if (visited.has(visitKey) || !isExistingFile(canonical)) {
      return;
    }
    visited.add(visitKey);

    const raw = readFileSync(canonical, "utf8");
    const cleaned = stripCommentsPreservingLines(raw, false);
    const parsedImports = extractLocalCssImports(cleaned, canonical, workspaceRoot);
    if (parsedImports.importsTailwind) {
      importsTailwind = true;
    }
    if (parsedImports.tailwindThemePath && !tailwindThemePath) {
      tailwindThemePath = parsedImports.tailwindThemePath;
    }
    // Visit imported sheets first to approximate CSS cascade order
    for (const importedAbs of parsedImports.localAndWorkspacePaths) {
      visit(importedAbs);
    }
    orderedFiles.push(canonical);
  };

  for (const rel of entryRelPaths) {
    const trimmed = rel.trim();
    if (trimmed.length === 0 || path.isAbsolute(trimmed)) {
      continue;
    }
    visit(path.resolve(rootDir, trimmed));
  }

  const cssFiles: string[] = [];
  const mergedTokens = new Map<string, CssTokenRecord>();
  const localDefinedTokens = new Set<string>();
  const localThemeTokens = new Set<string>();
  const allThemeReferenced = new Set<string>();
  const themeAliases = new Map<string, Set<string>>();
  const resetNamespaces = new Set<string>();
  const knownCssClasses = new Set<string>();
  const tokenReferences: TokenReferenceRecord[] = [];
  const customClasses = new Map<string, CustomClassDeclaration>();
  const invalidIgnores: InvalidIgnoreRecord[] = [];

  let primaryTokenFile: string | undefined;
  let primaryTokenBlock: TokenBlockKind | undefined;
  let bestTokenScore = -1;

  for (const absPath of orderedFiles) {
    const relPath = normalizeRelPath(rootDir, absPath);
    cssFiles.push(relPath);
    const contrib = scanSingleCssFile(absPath, relPath);

    if (!contrib.isNodeModules) {
      const fileTokenScore = contrib.rootDeclCount + contrib.themeDeclCount;
      if (fileTokenScore > 0 && fileTokenScore >= bestTokenScore) {
        bestTokenScore = fileTokenScore;
        primaryTokenFile = relPath;
        if (contrib.rootDeclCount >= contrib.themeDeclCount) {
          primaryTokenBlock = ":root";
        } else {
          primaryTokenBlock = contrib.preferInlineTheme ? "@theme inline" : "@theme";
        }
      }
    }

    for (const tok of contrib.definedTokens) {
      localDefinedTokens.add(tok);
    }
    for (const tok of contrib.themeDeclaredTokens) {
      localThemeTokens.add(tok);
    }
    for (const refName of contrib.themeReferenced) {
      allThemeReferenced.add(refName);
    }
    for (const ns of contrib.resetNamespaces) {
      resetNamespaces.add(ns);
    }
    for (const [themeTok, targets] of contrib.themeAliases) {
      const existing = themeAliases.get(themeTok) ?? new Set<string>();
      for (const target of targets) {
        existing.add(target);
      }
      themeAliases.set(themeTok, existing);
    }
    for (const utilName of contrib.utilityNames) {
      knownCssClasses.add(utilName);
    }
    tokenReferences.push(...contrib.tokenReferences);
    invalidIgnores.push(...contrib.invalidIgnores);

    for (const tok of contrib.tokens) {
      const existing = mergedTokens.get(tok.name);
      if (!existing) {
        mergedTokens.set(tok.name, { ...tok });
      } else {
        if (tok.lightValue) {
          existing.lightValue = tok.lightValue;
          existing.file = tok.file;
          existing.line = tok.line;
        }
        if (tok.darkValue) {
          existing.darkValue = tok.darkValue;
        }
        if (tok.themeMapped) {
          existing.themeMapped = true;
        }
      }
    }

    for (const [clsName, decl] of contrib.customClasses) {
      knownCssClasses.add(clsName);
      if (contrib.isNodeModules) {
        continue;
      }
      const existing = customClasses.get(clsName);
      if (!existing) {
        customClasses.set(clsName, { ...decl });
      } else if (decl.ignoredShadowUi) {
        existing.ignoredShadowUi = true;
      }
    }
  }

  for (const refName of allThemeReferenced) {
    const existing = mergedTokens.get(refName);
    if (existing) {
      existing.themeMapped = true;
    }
  }

  // Merge Tailwind v4 default theme (from installed `tailwindcss/theme.css` or built-in snapshot),
  // honoring any `@theme { --<ns>-*: initial; }` resets before re-applying project-local tokens.
  const definedTokens = new Set<string>();
  const themeTokens = new Set<string>();
  if (importsTailwind) {
    let baseTwTokens: ReadonlySet<string> = TAILWIND_V4_DEFAULT_THEME_TOKENS;
    if (tailwindThemePath) {
      const twContrib = scanSingleCssFile(
        tailwindThemePath,
        normalizeRelPath(rootDir, tailwindThemePath),
      );
      if (twContrib.themeDeclaredTokens.size > 0) {
        baseTwTokens = twContrib.themeDeclaredTokens;
      }
    }
    const filteredTw = filterThemeTokensWithResets(baseTwTokens, resetNamespaces);
    for (const tok of filteredTw) {
      definedTokens.add(tok);
      themeTokens.add(tok);
    }
  }

  for (const tok of localDefinedTokens) {
    definedTokens.add(tok);
  }
  for (const tok of localThemeTokens) {
    themeTokens.add(tok);
  }

  return {
    cssFiles,
    importsTailwind,
    ...(primaryTokenFile ? { primaryTokenFile } : {}),
    ...(primaryTokenBlock ? { primaryTokenBlock } : {}),
    tokens: [...mergedTokens.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    definedTokens,
    themeTokens,
    themeAliases,
    knownCssClasses,
    tokenReferences,
    customClasses,
    invalidIgnores,
  };
}
