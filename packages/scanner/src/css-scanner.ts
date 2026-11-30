import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import type { CssTokenRecord, TokenReferenceRecord } from "@kanon-ui/core";
import { type SelectorList, transform } from "lightningcss";
import { findWorkspaceRoot, resolveWorkspacePackageCss } from "./config-discovery.js";
import { type InlineIgnoreMap, isRuleIgnoredAtLine, parseInlineIgnores } from "./ignore.js";
import { buildLineIndex, offsetToLine, stripCommentsPreservingLines } from "./line-index.js";

interface CustomClassDeclaration {
  file: string;
  line: number;
  ignoredShadowUi: boolean;
}

export interface CssScanResult {
  /** All scanned CSS files in traversal order (entry + locally @imported stylesheets). */
  cssFiles: string[];
  tokens: CssTokenRecord[];
  /** All custom properties declared anywhere in the CSS graph (including local scopes). */
  definedTokens: Set<string>;
  /** Custom properties referenced via var(--x) without a fallback inside CSS. */
  tokenReferences: TokenReferenceRecord[];
  /** Custom class names mapped to their first 1-based declaration site in CSS. */
  customClasses: Map<string, CustomClassDeclaration>;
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
  const byToken = new Map<string, number[]>();
  // Only flag var(--token) without a fallback value (comma) to avoid false positives on intentional fallbacks
  for (const match of cleanedCss.matchAll(/\bvar\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g)) {
    const token = match[1];
    if (token) {
      const line = offsetToLine(lineStarts, match.index ?? 0);
      if (isRuleIgnoredAtLine(ignores, line, "kanon/undefined-token")) {
        continue;
      }
      const list = byToken.get(token) ?? [];
      list.push(line);
      byToken.set(token, list);
    }
  }
  return [...byToken.entries()]
    .map(([token, lines]) => ({
      token,
      file: relPath,
      line: lines[0] ?? 1,
      lines,
      count: lines.length,
    }))
    .toSorted((a, b) => a.line - b.line || a.token.localeCompare(b.token));
}

interface AtThemeInfo {
  /** Custom properties explicitly declared inside `@theme` (with value and 1-based line). */
  declared: Map<string, { line: number; value: string }>;
  /** Custom properties referenced via `var(--x)` inside `@theme` (do NOT count as declarations). */
  referenced: Set<string>;
}

function extractAtThemeProps(cleanedCss: string, lineStarts: readonly number[]): AtThemeInfo {
  const declared = new Map<string, { line: number; value: string }>();
  const referenced = new Set<string>();
  const themeStartRegex = /@theme(?:\s+(?:inline|static|default|reference))*\s*\{/g;
  for (const match of cleanedCss.matchAll(themeStartRegex)) {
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
    for (const prop of extractCustomPropsWithLines(body, startIdx, lineStarts)) {
      declared.set(prop.name, { line: prop.line, value: prop.value });
    }
    for (const varRef of body.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
      const refName = varRef[1];
      if (refName) {
        referenced.add(refName);
      }
    }
  }
  return { declared, referenced };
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

function extractLocalCssImports(
  cleanedCss: string,
  currentAbsPath: string,
  workspaceRoot: string,
): string[] {
  const imports: string[] = [];
  const dir = path.dirname(currentAbsPath);
  const req = createRequire(currentAbsPath);
  const importRegex = /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)')\s*\)?[^;]*;/g;

  for (const match of cleanedCss.matchAll(importRegex)) {
    const specifier = (match[1] ?? match[2] ?? "").trim();
    // Reject remote URLs, data URIs, absolute filesystem paths, and Tailwind's own core virtual entry
    if (
      !specifier ||
      /^(?:https?:|data:|\/\/)/.test(specifier) ||
      specifier.startsWith("/") ||
      path.isAbsolute(specifier) ||
      /^[a-zA-Z]:/.test(specifier) ||
      specifier === "tailwindcss" ||
      specifier.startsWith("tailwindcss/")
    ) {
      continue;
    }

    const localCandidates = specifier.toLowerCase().endsWith(".css")
      ? [path.resolve(dir, specifier)]
      : [path.resolve(dir, `${specifier}.css`)];

    const resolvedLocal = localCandidates.find(
      (cand) => cand.toLowerCase().endsWith(".css") && isExistingFile(cand),
    );
    if (resolvedLocal) {
      imports.push(resolvedLocal);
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
        imports.push(resolvedPkg);
      }
    }
  }

  return imports;
}

interface SingleCssContribution {
  relPath: string;
  tokens: CssTokenRecord[];
  definedTokens: Set<string>;
  themeReferenced: Set<string>;
  tokenReferences: TokenReferenceRecord[];
  customClasses: Map<string, CustomClassDeclaration>;
}

function scanSingleCssFile(absPath: string, relPath: string): SingleCssContribution {
  const cssText = readFileSync(absPath, "utf8");
  const ignores = parseInlineIgnores(cssText);
  const cleanedCss = stripCommentsPreservingLines(cssText, false);
  const lineStarts = buildLineIndex(cleanedCss);
  const themeInfo = extractAtThemeProps(cleanedCss, lineStarts);

  const tokenMap = new Map<string, CssTokenRecord>();
  const definedTokens = new Set<string>();
  const customClasses = new Map<string, CustomClassDeclaration>();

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
          // LightningCSS rule.value.loc.line is 0-based; normalize to 1-based line numbers
          const ruleLine = rule.value.loc.line + 1;
          collectClassNamesFromSelectors(selectors, relPath, ruleLine, ignores, customClasses);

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
  // (avoids LightningCSS serializing oklch/color ASTs into JSON objects and tracks @media ancestors)
  for (const block of parseScopedCssBlocks(cleanedCss)) {
    const isDark = isDarkRootBlock(block.selector, block.ancestors);
    const isRoot = !isDark && isLightRootBlock(block.selector, block.ancestors);
    for (const seg of block.directSegments) {
      for (const prop of extractCustomPropsWithLines(seg.text, seg.offset, lineStarts)) {
        definedTokens.add(prop.name);
        if (isDark) {
          const token = ensureToken(prop.name, prop.line);
          token.darkValue = prop.value;
        } else if (isRoot) {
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

  // Explicitly declared `@theme` properties enter `tokenMap`; preserve concrete `@theme` values
  // (while keeping `var(--x)` aliases without duplicating `:root` values into `DESIGN.md` tables)
  for (const [name, meta] of themeInfo.declared) {
    definedTokens.add(name);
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

  return {
    relPath,
    tokens: [...tokenMap.values()],
    definedTokens,
    themeReferenced: themeInfo.referenced,
    tokenReferences: extractCssVarReferences(cleanedCss, relPath, lineStarts, ignores),
    customClasses,
  };
}

/**
 * Recursively scans one or more CSS entry files and all locally/package `@import`ed stylesheets
 * using LightningCSS (Rust NAPI), preserving CSS cascade order and exact `file:line` sites.
 */
export function scanCssGraph(rootDir: string, entryRelPaths: readonly string[]): CssScanResult {
  const workspaceRoot = findWorkspaceRoot(rootDir);
  const visited = new Set<string>();
  const orderedFiles: string[] = [];

  const visit = (absPath: string) => {
    const canonical = path.resolve(absPath);
    const visitKey = normalizeVisitKey(canonical);
    if (visited.has(visitKey) || !isExistingFile(canonical)) {
      return;
    }
    visited.add(visitKey);

    const raw = readFileSync(canonical, "utf8");
    const cleaned = stripCommentsPreservingLines(raw, false);
    // Visit imported sheets first to approximate CSS cascade order
    for (const importedAbs of extractLocalCssImports(cleaned, canonical, workspaceRoot)) {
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
  const definedTokens = new Set<string>();
  const allThemeReferenced = new Set<string>();
  const tokenReferences: TokenReferenceRecord[] = [];
  const customClasses = new Map<string, CustomClassDeclaration>();

  for (const absPath of orderedFiles) {
    const relPath = normalizeRelPath(rootDir, absPath);
    cssFiles.push(relPath);
    const contrib = scanSingleCssFile(absPath, relPath);

    for (const tok of contrib.definedTokens) {
      definedTokens.add(tok);
    }
    for (const refName of contrib.themeReferenced) {
      allThemeReferenced.add(refName);
    }
    tokenReferences.push(...contrib.tokenReferences);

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
      const existing = customClasses.get(clsName);
      if (!existing) {
        customClasses.set(clsName, { ...decl });
      } else if (decl.ignoredShadowUi) {
        existing.ignoredShadowUi = true;
      }
    }
  }

  // Mark tokens defined in imported stylesheets as themeMapped when referenced in an importer's `@theme`
  for (const refName of allThemeReferenced) {
    const existing = mergedTokens.get(refName);
    if (existing) {
      existing.themeMapped = true;
    }
  }

  return {
    cssFiles,
    tokens: [...mergedTokens.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    definedTokens,
    tokenReferences,
    customClasses,
  };
}
