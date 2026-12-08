import { existsSync, readFileSync } from "node:fs";
import type { CanonManifest, CssTokenRecord } from "@kanon-ui/core";
import { KanonError } from "@kanon-ui/core";
import { transform } from "lightningcss";
import { compileCanonTokens } from "./oklch.js";
import { assertWithinWorkspace, atomicWriteFile } from "./workspace-guard.js";

export const KANON_THEME_END = "/* kanon:theme:end */";
const KANON_THEME_FENCE_REGEX =
  /\/\*\s*kanon:theme:start\b[^*]*\*\/[\s\S]*?\/\*\s*kanon:theme:end\s*\*\//;

function sanitizeCssCommentField(raw: string): string {
  return raw.replace(/[\r\n*/]+/g, "-").trim() || "unknown";
}

function sanitizeCssDeclarationValue(raw: string, fieldName: string): string {
  if (/[;{}\r\n]|\/\*/.test(raw)) {
    throw new KanonError(
      "KANON_INVALID_CANON",
      `Canon field "${fieldName}" contains forbidden CSS control characters.`,
    );
  }
  return raw.trim();
}

function stripCssComments(rawCss: string): string {
  let out = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < rawCss.length; i += 1) {
    const ch = rawCss[i] ?? "";
    const next = rawCss[i + 1] ?? "";
    if (!inSingle && !inDouble && ch === "/" && next === "*") {
      const end = rawCss.indexOf("*/", i + 2);
      if (end < 0) {
        break;
      }
      i = end + 1;
      continue;
    }
    if (ch === "'" && !inDouble && rawCss[i - 1] !== "\\") {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && rawCss[i - 1] !== "\\") {
      inDouble = !inDouble;
    }
    out += ch;
  }
  return out;
}

/**
 * Removes top-level stock `:root { ... }`, `.dark { ... }`, and `@theme inline { ... }` blocks
 * while preserving `@import`, `@custom-variant`, `@layer`, and user-defined custom rules.
 */
function stripStockThemeBlocks(rawCss: string): string {
  const ranges: Array<[number, number]> = [];
  let i = 0;
  let depth = 0;
  let stmtStart = 0;
  let inSingle = false;
  let inDouble = false;

  while (i < rawCss.length) {
    const ch = rawCss[i] ?? "";
    const next = rawCss[i + 1] ?? "";
    if (!inSingle && !inDouble && ch === "/" && next === "*") {
      const end = rawCss.indexOf("*/", i + 2);
      if (end < 0) {
        break;
      }
      i = end + 2;
      continue;
    }
    if (ch === "'" && !inDouble && rawCss[i - 1] !== "\\") {
      inSingle = !inSingle;
      i += 1;
      continue;
    }
    if (ch === '"' && !inSingle && rawCss[i - 1] !== "\\") {
      inDouble = !inDouble;
      i += 1;
      continue;
    }
    if (inSingle || inDouble) {
      i += 1;
      continue;
    }

    if (depth === 0 && ch === ";") {
      stmtStart = i + 1;
      i += 1;
      continue;
    }

    if (ch === "{") {
      if (depth === 0) {
        const prelude = stripCssComments(rawCss.slice(stmtStart, i)).trim();
        const isStockBlock =
          prelude === ":root" || prelude === ".dark" || /^@theme(?:\s+inline)?$/.test(prelude);
        let j = i + 1;
        let innerDepth = 1;
        let sQ = false;
        let dQ = false;
        while (j < rawCss.length && innerDepth > 0) {
          const c2 = rawCss[j] ?? "";
          const n2 = rawCss[j + 1] ?? "";
          if (!sQ && !dQ && c2 === "/" && n2 === "*") {
            const end = rawCss.indexOf("*/", j + 2);
            j = end < 0 ? rawCss.length : end + 2;
            continue;
          }
          if (c2 === "'" && !dQ && rawCss[j - 1] !== "\\") sQ = !sQ;
          else if (c2 === '"' && !sQ && rawCss[j - 1] !== "\\") dQ = !dQ;
          else if (!sQ && !dQ) {
            if (c2 === "{") innerDepth += 1;
            else if (c2 === "}") innerDepth -= 1;
          }
          j += 1;
        }
        if (isStockBlock) {
          ranges.push([stmtStart, j]);
        }
        i = j;
        stmtStart = j;
        continue;
      }
      depth += 1;
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
    }
    i += 1;
  }

  if (ranges.length === 0) {
    return rawCss;
  }
  let out = "";
  let cursor = 0;
  for (const [start, end] of ranges) {
    out += rawCss.slice(cursor, start);
    cursor = end;
  }
  out += rawCss.slice(cursor);
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Detects chromatic (non-monochrome gray) CSS color literals across OKLCH (decimal or `%`),
 * HSL/HSLA, shadcn v3 bare space-separated HSL (`221.2 83.2% 53.3%`), 3/4/6/8-digit hex,
 * RGB/RGBA, OKLAB, LCH, and `color(srgb ...)`.
 */
function hasNonStockChromaticValue(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  const lower = value.trim().toLowerCase();

  // oklch(0.625 0.19 250) or oklch(62.5% 0.19 250)
  const oklchMatch = /^oklch\(\s*[\d.]+%?\s+([\d.]+)/.exec(lower);
  if (oklchMatch?.[1] !== undefined) {
    const chroma = Number.parseFloat(oklchMatch[1]);
    return Number.isFinite(chroma) && chroma > 0.025;
  }

  // oklab(0.6 -0.1 0.12)
  const oklabMatch = /^oklab\(\s*[\d.]+%?\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)/.exec(lower);
  if (oklabMatch?.[1] !== undefined && oklabMatch[2] !== undefined) {
    const a = Number.parseFloat(oklabMatch[1]);
    const b = Number.parseFloat(oklabMatch[2]);
    return Number.isFinite(a) && Number.isFinite(b) && Math.hypot(a, b) > 0.025;
  }

  // lch(55% 45 250)
  const lchMatch = /^lch\(\s*[\d.]+%?\s+([\d.]+)/.exec(lower);
  if (lchMatch?.[1] !== undefined) {
    const chroma = Number.parseFloat(lchMatch[1]);
    return Number.isFinite(chroma) && chroma > 8;
  }

  // hsl(...) / hsla(...) AND shadcn v3 bare space-separated HSL (`221.2 83.2% 53.3%`)
  const hslMatch =
    /^(?:(?:hsl|hsla)\(\s*)?[\d.]+(?:deg|turn|rad)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/.exec(lower);
  if (hslMatch?.[1] !== undefined) {
    const sat = Number.parseFloat(hslMatch[1]);
    return Number.isFinite(sat) && sat > 12;
  }

  // rgb(...) / rgba(...)
  const rgbMatch = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(lower);
  if (rgbMatch?.[1] !== undefined && rgbMatch[2] !== undefined && rgbMatch[3] !== undefined) {
    const r = Number.parseFloat(rgbMatch[1]);
    const g = Number.parseFloat(rgbMatch[2]);
    const b = Number.parseFloat(rgbMatch[3]);
    return Math.max(r, g, b) - Math.min(r, g, b) > 18;
  }

  // color(srgb r g b)
  const colorSrgbMatch = /^color\(\s*(?:srgb|display-p3)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(
    lower,
  );
  if (
    colorSrgbMatch?.[1] !== undefined &&
    colorSrgbMatch[2] !== undefined &&
    colorSrgbMatch[3] !== undefined
  ) {
    const r = Number.parseFloat(colorSrgbMatch[1]);
    const g = Number.parseFloat(colorSrgbMatch[2]);
    const b = Number.parseFloat(colorSrgbMatch[3]);
    return Math.max(r, g, b) - Math.min(r, g, b) > 0.07;
  }

  // 3/4/6/8-digit hex colors where R, G, B channels are not near-equal grays
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(lower);
  if (hexMatch?.[1]) {
    const hex = hexMatch[1];
    let r: number;
    let g: number;
    let b: number;
    if (hex.length <= 4) {
      r = Number.parseInt(`${hex[0]}${hex[0]}`, 16);
      g = Number.parseInt(`${hex[1]}${hex[1]}`, 16);
      b = Number.parseInt(`${hex[2]}${hex[2]}`, 16);
    } else {
      r = Number.parseInt(hex.slice(0, 2), 16);
      g = Number.parseInt(hex.slice(2, 4), 16);
      b = Number.parseInt(hex.slice(4, 6), 16);
    }
    return Math.max(r, g, b) - Math.min(r, g, b) > 18;
  }

  return false;
}

export function isBrownfieldDesignSystem(
  cssTokens: readonly CssTokenRecord[],
  appFileCount: number,
  rawCssText?: string,
): boolean {
  if (rawCssText && KANON_THEME_FENCE_REGEX.test(rawCssText)) {
    return false;
  }
  if (cssTokens.length < 12 || appFileCount < 3) {
    return false;
  }
  let chromaticCount = 0;
  for (const tok of cssTokens) {
    // Stock shadcn always includes --destructive (red) and --chart-*; require >= 2 chromatic brand/surface tokens outside those
    if (tok.name === "--destructive" || tok.name.startsWith("--chart-")) {
      continue;
    }
    if (hasNonStockChromaticValue(tok.lightValue) || hasNonStockChromaticValue(tok.darkValue)) {
      chromaticCount += 1;
    }
  }
  return chromaticCount >= 2;
}

export function detectLegacyTailwindV3Css(rawCssText: string): boolean {
  const stripped = stripCssComments(rawCssText);
  const hasV3Directive =
    /@tailwind\s+(?:base|components|utilities)\s*;/.test(stripped) ||
    /@import\s+["']tailwindcss\/(?:base|components|utilities)["']/.test(stripped);
  return (
    hasV3Directive && !/@import\s+["']tailwindcss["']/.test(stripped) && !/@theme\b/.test(stripped)
  );
}

export function renderManagedCanonCssBlock(
  canon: CanonManifest,
  options?: { primaryHueOverride?: number | undefined; legacyTailwindV3?: boolean | undefined },
): string {
  const compiled = compileCanonTokens(canon, {
    primaryHueOverride: options?.primaryHueOverride,
    legacyTailwindV3: options?.legacyTailwindV3,
  });

  const safeId = sanitizeCssCommentField(canon.id);
  const safeVersion = sanitizeCssCommentField(canon.provenance.version);

  const lines: string[] = [
    `/* kanon:theme:start canon=${safeId} version=${safeVersion} */`,
    ":root {",
  ];
  for (const tok of compiled.tokens) {
    const val = sanitizeCssDeclarationValue(tok.light, tok.name);
    lines.push(`  ${tok.name}: ${val};`);
  }
  lines.push("}", "", ".dark {");
  for (const tok of compiled.tokens) {
    const val = sanitizeCssDeclarationValue(tok.dark, tok.name);
    lines.push(`  ${tok.name}: ${val};`);
  }
  lines.push("}");

  if (!options?.legacyTailwindV3) {
    lines.push("", "@theme inline {");
    for (const entry of compiled.themeInlineEntries) {
      lines.push(`  ${entry.themeVar}: ${entry.valueExpr};`);
    }
    lines.push("}");
  }

  lines.push(KANON_THEME_END);
  return lines.join("\n");
}

function validateCssSyntaxWithLightning(cssContent: string, filename: string): void {
  try {
    transform({
      filename,
      code: Buffer.from(cssContent, "utf8"),
      errorRecovery: false,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new KanonError(
      "KANON_RUNTIME_ERROR",
      `Compiled CSS failed LightningCSS syntax verification for "${filename}": ${msg}`,
      { cause: err },
    );
  }
}

export interface PatchCssOptions {
  cssAbsPath: string;
  workspaceRoot: string;
  canon: CanonManifest;
  existingCssTokens?: readonly CssTokenRecord[] | undefined;
  appFileCount?: number | undefined;
  primaryHueOverride?: number | undefined;
  forceCanon?: boolean | undefined;
}

export interface PatchCssResult {
  mode: "created" | "updated-fence" | "replaced-stock" | "brownfield-preserved";
  legacyTailwindV3: boolean;
  cssAbsPath: string;
}

/**
 * Idempotently writes or updates the managed Kanon OKLCH token block in the project's CSS entry,
 * preserving Brownfield custom design systems unless `forceCanon` is set and verifying the output
 * buffer through LightningCSS before atomic disk commit.
 */
export function patchCssEntryWithCanon(options: PatchCssOptions): PatchCssResult {
  const { cssAbsPath, workspaceRoot, canon } = options;
  assertWithinWorkspace(workspaceRoot, cssAbsPath, "CSS entry");

  if (!existsSync(cssAbsPath)) {
    const block = renderManagedCanonCssBlock(canon, {
      primaryHueOverride: options.primaryHueOverride,
      legacyTailwindV3: false,
    });
    const freshCss = [
      '@import "tailwindcss";',
      "@custom-variant dark (&:is(.dark *));",
      "",
      block,
      "",
    ].join("\n");
    validateCssSyntaxWithLightning(freshCss, cssAbsPath);
    atomicWriteFile(workspaceRoot, cssAbsPath, freshCss, "CSS entry");
    return { mode: "created", legacyTailwindV3: false, cssAbsPath };
  }

  const rawCss = readFileSync(cssAbsPath, "utf8");
  const eol = rawCss.includes("\r\n") ? "\r\n" : "\n";
  const legacyV3 = detectLegacyTailwindV3Css(rawCss);

  if (
    !options.forceCanon &&
    isBrownfieldDesignSystem(options.existingCssTokens ?? [], options.appFileCount ?? 0, rawCss)
  ) {
    return { mode: "brownfield-preserved", legacyTailwindV3: legacyV3, cssAbsPath };
  }

  const block = renderManagedCanonCssBlock(canon, {
    primaryHueOverride: options.primaryHueOverride,
    legacyTailwindV3: legacyV3,
  }).replace(/\n/g, eol);

  if (KANON_THEME_FENCE_REGEX.test(rawCss)) {
    const updated = rawCss.replace(KANON_THEME_FENCE_REGEX, () => block);
    validateCssSyntaxWithLightning(updated, cssAbsPath);
    if (updated !== rawCss) {
      atomicWriteFile(workspaceRoot, cssAbsPath, updated, "CSS entry");
    }
    return { mode: "updated-fence", legacyTailwindV3: legacyV3, cssAbsPath };
  }

  // Strip unmodified stock `:root`, `.dark`, and `@theme inline` blocks on Greenfield bootstrap
  // while preserving imports, `@custom-variant`, `@layer base`, and user custom utilities.
  const stripped = stripStockThemeBlocks(rawCss).trimEnd();
  const nextCss = stripped.length > 0 ? `${stripped}${eol}${eol}${block}${eol}` : `${block}${eol}`;
  validateCssSyntaxWithLightning(nextCss, cssAbsPath);
  atomicWriteFile(workspaceRoot, cssAbsPath, nextCss, "CSS entry");
  return { mode: "replaced-stock", legacyTailwindV3: legacyV3, cssAbsPath };
}
