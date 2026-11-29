import { readFileSync } from "node:fs";
import type { CssTokenRecord } from "@kanon/core";
import { type SelectorList, transform } from "lightningcss";

export interface CssScanResult {
  tokens: CssTokenRecord[];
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
    // Also capture referenced vars inside @theme (e.g. --color-primary: var(--primary))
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
 * custom class definitions and CSS custom property tokens.
 */
export function scanCssFile(absPath: string): CssScanResult {
  const cssText = readFileSync(absPath, "utf8");
  const themeMapped = extractAtThemeProps(cssText);

  const tokenMap = new Map<string, CssTokenRecord>();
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

  // Backfill exact raw light values from :root blocks so oklch() / --alpha() strings remain human-readable
  const rootBlockRegex = /:root\s*\{([^}]+)\}/g;
  for (const match of cssText.matchAll(rootBlockRegex)) {
    const body = match[1];
    if (!body) {
      continue;
    }
    for (const [name, value] of extractCustomPropsFromText(body)) {
      const token = ensureToken(name);
      token.lightValue = value;
    }
  }

  // Ensure @theme-only tokens are represented
  for (const name of themeMapped) {
    ensureToken(name);
  }

  // Exclude `.dark` utility toggle class from custom shadow-class tracking
  customClasses.delete("dark");

  return {
    tokens: [...tokenMap.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    customClasses: [...customClasses].toSorted(),
  };
}
