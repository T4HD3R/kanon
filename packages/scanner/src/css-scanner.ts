import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { CssTokenRecord, TokenReferenceRecord } from "@kanon/core";
import { type SelectorList, transform } from "lightningcss";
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

function extractCustomPropsWithLines(
  block: string,
  baseOffset: number,
  lineStarts: readonly number[],
): Array<{ name: string; value: string; line: number }> {
  const props: Array<{ name: string; value: string; line: number }> = [];
  const propRegex = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g;
  for (const match of block.matchAll(propRegex)) {
    const name = match[1];
    const value = match[2];
    if (name && value) {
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

function extractAtThemeProps(
  cleanedCss: string,
  lineStarts: readonly number[],
): Map<string, number> {
  const names = new Map<string, number>();
  const themeStartRegex = /@theme(?:\s+inline)?\s*\{/g;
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
      if (!names.has(prop.name)) {
        names.set(prop.name, prop.line);
      }
    }
    for (const varRef of body.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)) {
      const refName = varRef[1];
      if (refName && !names.has(refName)) {
        names.set(refName, offsetToLine(lineStarts, startIdx + (varRef.index ?? 0)));
      }
    }
  }
  return names;
}

function extractLocalCssImports(cleanedCss: string, currentAbsPath: string): string[] {
  const imports: string[] = [];
  const dir = path.dirname(currentAbsPath);
  const importRegex = /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)')\s*\)?[^;]*;/g;

  for (const match of cleanedCss.matchAll(importRegex)) {
    const specifier = (match[1] ?? match[2] ?? "").trim();
    if (!specifier || /^(?:https?:|data:|\/\/)/.test(specifier)) {
      continue;
    }

    const candidates = specifier.endsWith(".css")
      ? [path.resolve(dir, specifier)]
      : [path.resolve(dir, specifier), path.resolve(dir, `${specifier}.css`)];

    const resolved = candidates.find((cand) => existsSync(cand));
    if (resolved) {
      imports.push(resolved);
    }
  }

  return imports;
}

function selectorMatchesRoot(selectors: SelectorList): boolean {
  return selectors.some((sel) =>
    sel.some((comp) => comp.type === "pseudo-class" && comp.kind === "root"),
  );
}

function selectorMatchesDark(selectors: SelectorList): boolean {
  return selectors.some((sel) => sel.some((comp) => comp.type === "class" && comp.name === "dark"));
}

interface SingleCssContribution {
  relPath: string;
  tokens: CssTokenRecord[];
  definedTokens: Set<string>;
  tokenReferences: TokenReferenceRecord[];
  customClasses: Map<string, CustomClassDeclaration>;
}

function scanSingleCssFile(absPath: string, relPath: string): SingleCssContribution {
  const cssText = readFileSync(absPath, "utf8");
  const ignores = parseInlineIgnores(cssText);
  const cleanedCss = stripCommentsPreservingLines(cssText, false);
  const lineStarts = buildLineIndex(cleanedCss);
  const themeMapped = extractAtThemeProps(cleanedCss, lineStarts);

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
      themeMapped: themeMapped.has(name),
    };
    tokenMap.set(name, created);
    return created;
  };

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

          const isRoot = selectorMatchesRoot(selectors);
          const isDark = selectorMatchesDark(selectors);
          const decls = rule.value.declarations?.declarations ?? [];

          for (const decl of decls) {
            if (decl.property !== "custom") {
              continue;
            }
            const propName = decl.value.name;
            if (!propName.startsWith("--")) {
              continue;
            }
            definedTokens.add(propName);
            const token = ensureToken(propName, ruleLine);
            const rawVal = decl.value.value
              .map((part) => {
                if (part.type === "token") {
                  const t = part.value;
                  if (t.type === "ident" || t.type === "white-space") {
                    return t.value;
                  }
                  if (t.type === "number") {
                    return String(t.value);
                  }
                  if (t.type === "dimension") {
                    return `${t.value}${t.unit}`;
                  }
                  if (t.type === "percentage") {
                    return `${Math.round(t.value * 10000) / 100}%`;
                  }
                  if (t.type === "delim") {
                    return t.value;
                  }
                  if (t.type === "hash" || t.type === "id-hash") {
                    return `#${t.value}`;
                  }
                  return "";
                }
                if (part.type === "color") {
                  return JSON.stringify(part.value);
                }
                if (part.type === "var") {
                  return `var(${part.value.name.ident})`;
                }
                return "";
              })
              .join("")
              .trim();

            if (rawVal) {
              if (isDark && !token.darkValue) {
                token.darkValue = rawVal;
              } else if (isRoot && !token.lightValue) {
                token.lightValue = rawVal;
              }
            }
          }
          return undefined;
        },
      },
    },
  });

  // Backfill exact raw light values and exact lines from :root blocks
  const rootBlockRegex = /:root\s*\{([^}]+)\}/g;
  for (const match of cleanedCss.matchAll(rootBlockRegex)) {
    const body = match[1];
    if (!body) {
      continue;
    }
    const bodyStart = (match.index ?? 0) + match[0].indexOf("{") + 1;
    for (const prop of extractCustomPropsWithLines(body, bodyStart, lineStarts)) {
      definedTokens.add(prop.name);
      const token = ensureToken(prop.name, prop.line);
      token.file = relPath;
      token.line = prop.line;
      token.lightValue = prop.value;
    }
  }

  for (const prop of extractCustomPropsWithLines(cleanedCss, 0, lineStarts)) {
    definedTokens.add(prop.name);
  }
  for (const propMatch of cleanedCss.matchAll(/@property\s+(--[a-zA-Z0-9_-]+)/g)) {
    if (propMatch[1]) {
      definedTokens.add(propMatch[1]);
    }
  }

  for (const [name, line] of themeMapped) {
    ensureToken(name, line);
  }

  customClasses.delete("dark");

  return {
    relPath,
    tokens: [...tokenMap.values()],
    definedTokens,
    tokenReferences: extractCssVarReferences(cleanedCss, relPath, lineStarts, ignores),
    customClasses,
  };
}

/**
 * Recursively scans one or more CSS entry files and all locally `@import`ed stylesheets
 * using LightningCSS (Rust NAPI), preserving CSS cascade order and exact `file:line` sites.
 */
export function scanCssGraph(rootDir: string, entryRelPaths: readonly string[]): CssScanResult {
  const visited = new Set<string>();
  const orderedFiles: string[] = [];

  const visit = (absPath: string) => {
    const canonical = path.resolve(absPath);
    if (visited.has(canonical) || !existsSync(canonical)) {
      return;
    }
    visited.add(canonical);

    const raw = readFileSync(canonical, "utf8");
    const cleaned = stripCommentsPreservingLines(raw, false);
    // Visit imported sheets first to approximate CSS cascade order
    for (const importedAbs of extractLocalCssImports(cleaned, canonical)) {
      visit(importedAbs);
    }
    orderedFiles.push(canonical);
  };

  for (const rel of entryRelPaths) {
    if (rel.trim().length === 0) {
      continue;
    }
    visit(path.resolve(rootDir, rel));
  }

  const cssFiles: string[] = [];
  const mergedTokens = new Map<string, CssTokenRecord>();
  const definedTokens = new Set<string>();
  const tokenReferences: TokenReferenceRecord[] = [];
  const customClasses = new Map<string, CustomClassDeclaration>();

  for (const absPath of orderedFiles) {
    const relPath = normalizeRelPath(rootDir, absPath);
    cssFiles.push(relPath);
    const contrib = scanSingleCssFile(absPath, relPath);

    for (const tok of contrib.definedTokens) {
      definedTokens.add(tok);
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

  return {
    cssFiles,
    tokens: [...mergedTokens.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    definedTokens,
    tokenReferences,
    customClasses,
  };
}
