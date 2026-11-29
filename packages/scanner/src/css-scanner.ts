import { readFileSync } from "node:fs";
import type { CssTokenRecord, TokenReferenceRecord } from "@kanon/core";
import { type SelectorList, transform } from "lightningcss";
import { buildLineIndex, offsetToLine, stripCommentsPreservingLines } from "./line-index.js";

export interface CssScanResult {
  tokens: CssTokenRecord[];
  /** All custom properties declared anywhere in CSS (including local component scopes). */
  definedTokens: Set<string>;
  /** Custom properties referenced via var(--x) without a fallback inside CSS. */
  tokenReferences: TokenReferenceRecord[];
  /** Custom class names mapped to their first 1-based declaration line in CSS. */
  customClassLines: Map<string, number>;
}

function normalizeCssValue(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

function collectClassNamesFromSelectors(
  selectors: SelectorList,
  line: number,
  out: Map<string, number>,
): void {
  for (const selector of selectors) {
    for (const component of selector) {
      if (component.type === "class" && !out.has(component.name)) {
        out.set(component.name, Math.max(1, line));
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
): TokenReferenceRecord[] {
  const byToken = new Map<string, number[]>();
  // Only flag var(--token) without a fallback value (comma) to avoid false positives on intentional fallbacks
  for (const match of cleanedCss.matchAll(/\bvar\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g)) {
    const token = match[1];
    if (token) {
      const line = offsetToLine(lineStarts, match.index ?? 0);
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

function selectorMatchesRoot(selectors: SelectorList): boolean {
  return selectors.some((sel) =>
    sel.some((comp) => comp.type === "pseudo-class" && comp.kind === "root"),
  );
}

function selectorMatchesDark(selectors: SelectorList): boolean {
  return selectors.some((sel) => sel.some((comp) => comp.type === "class" && comp.name === "dark"));
}

/**
 * Scans a Tailwind v4 / standard CSS entry using LightningCSS (Rust NAPI) for
 * custom class definitions, CSS custom property tokens, and var(--*) references with line numbers.
 */
export function scanCssFile(absPath: string, relPath: string): CssScanResult {
  const cssText = readFileSync(absPath, "utf8");
  const cleanedCss = stripCommentsPreservingLines(cssText, false);
  const lineStarts = buildLineIndex(cleanedCss);
  const themeMapped = extractAtThemeProps(cleanedCss, lineStarts);

  const tokenMap = new Map<string, CssTokenRecord>();
  const definedTokens = new Set<string>();
  const customClassLines = new Map<string, number>();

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
          collectClassNamesFromSelectors(selectors, ruleLine, customClassLines);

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

  customClassLines.delete("dark");

  return {
    tokens: [...tokenMap.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    definedTokens,
    tokenReferences: extractCssVarReferences(cleanedCss, relPath, lineStarts),
    customClassLines,
  };
}
