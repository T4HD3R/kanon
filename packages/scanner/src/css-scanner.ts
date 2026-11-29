import { readFileSync } from "node:fs";
import type { CssTokenRecord, TokenReferenceRecord } from "@kanon/core";
import { type SelectorList, transform } from "lightningcss";

export interface CssScanResult {
  tokens: CssTokenRecord[];
  /** All custom properties declared anywhere in CSS (including local component scopes). */
  definedTokens: Set<string>;
  /** Custom properties referenced via var(--x) without a fallback inside CSS. */
  tokenReferences: TokenReferenceRecord[];
  customClasses: string[];
}

function normalizeCssValue(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

function collectClassNamesFromSelectors(selectors: SelectorList, out: Set<string>): void {
  for (const selector of selectors) {
    for (const component of selector) {
      if (component.type === "class") {
        out.add(component.name);
      }
    }
  }
}

function extractCustomPropsFromText(block: string): Map<string, string> {
  const props = new Map<string, string>();
  const propRegex = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g;
  for (const match of block.matchAll(propRegex)) {
    const name = match[1];
    const value = match[2];
    if (name && value) {
      props.set(name, normalizeCssValue(value));
    }
  }
  return props;
}

function stripCssComments(cssText: string): string {
  return cssText.replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractCssVarReferences(cssText: string, relPath: string): TokenReferenceRecord[] {
  const cleaned = stripCssComments(cssText);
  const counts = new Map<string, number>();
  // Only flag var(--token) without a fallback value (comma) to avoid false positives on intentional fallbacks
  for (const match of cleaned.matchAll(/\bvar\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g)) {
    const token = match[1];
    if (token) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([token, count]) => ({ token, file: relPath, count }))
    .toSorted((a, b) => a.token.localeCompare(b.token));
}

function extractAtThemeProps(cssText: string): Set<string> {
  const names = new Set<string>();
  const themeStartRegex = /@theme(?:\s+inline)?\s*\{/g;
  for (const match of cssText.matchAll(themeStartRegex)) {
    const startIdx = (match.index ?? 0) + match[0].length;
    let depth = 1;
    let cursor = startIdx;
    while (cursor < cssText.length && depth > 0) {
      const ch = cssText[cursor];
      if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
      }
      cursor += 1;
    }
    const body = cssText.slice(startIdx, Math.max(startIdx, cursor - 1));
    for (const propName of extractCustomPropsFromText(body).keys()) {
      names.add(propName);
    }
    for (const varRef of body.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)) {
      if (varRef[1]) {
        names.add(varRef[1]);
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
 * custom class definitions, CSS custom property tokens, and var(--*) references.
 */
export function scanCssFile(absPath: string, relPath: string): CssScanResult {
  const cssText = readFileSync(absPath, "utf8");
  const cleanedCss = stripCssComments(cssText);
  const themeMapped = extractAtThemeProps(cleanedCss);

  const tokenMap = new Map<string, CssTokenRecord>();
  const definedTokens = new Set<string>();
  const customClasses = new Set<string>();

  const ensureToken = (name: string): CssTokenRecord => {
    const existing = tokenMap.get(name);
    if (existing) {
      return existing;
    }
    const created: CssTokenRecord = {
      name,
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
          collectClassNamesFromSelectors(selectors, customClasses);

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
            const token = ensureToken(propName);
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

  // Backfill exact raw light values from :root blocks so oklch() / --alpha() strings stay human-readable
  const rootBlockRegex = /:root\s*\{([^}]+)\}/g;
  for (const match of cleanedCss.matchAll(rootBlockRegex)) {
    const body = match[1];
    if (!body) {
      continue;
    }
    for (const [name, value] of extractCustomPropsFromText(body)) {
      definedTokens.add(name);
      const token = ensureToken(name);
      token.lightValue = value;
    }
  }

  // Also capture custom property declarations inside @theme / @property / nested rules
  for (const [name] of extractCustomPropsFromText(cleanedCss)) {
    definedTokens.add(name);
  }
  for (const propMatch of cleanedCss.matchAll(/@property\s+(--[a-zA-Z0-9_-]+)/g)) {
    if (propMatch[1]) {
      definedTokens.add(propMatch[1]);
    }
  }

  for (const name of themeMapped) {
    ensureToken(name);
  }

  customClasses.delete("dark");

  return {
    tokens: [...tokenMap.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    definedTokens,
    tokenReferences: extractCssVarReferences(cssText, relPath),
    customClasses: [...customClasses].toSorted(),
  };
}
