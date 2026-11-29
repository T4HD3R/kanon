import { readFileSync } from "node:fs";
import path from "node:path";
import type { PrimitiveRecord, ScannedFileRecord, TokenReferenceRecord } from "@kanon/core";
import { parseSync, Visitor } from "oxc-parser";
import { buildLineIndex, offsetToLine, stripCommentsPreservingLines } from "./line-index.js";

const RAW_INTERACTIVE_TAGS = new Set(["button", "input", "select", "textarea", "table"]);
const ARBITRARY_TW_REGEX =
  /\b(?:[a-z0-9-]+:)*(?:text|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min-w|max-w|min-h|max-h|gap|rounded|bg|border|leading|tracking)-\[[^\]]+\]/g;
const TW_V4_VAR_SHORTHAND_REGEX =
  /\b(?:[a-z0-9-]+:)*(?:bg|text|border|ring|outline|fill|stroke|from|via|to|shadow|decoration|accent|caret|divide)-\((--[a-zA-Z0-9_-]+)\)/g;

function normalizeRelPath(rootDir: string, absPath: string): string {
  return path.relative(rootDir, absPath).replace(/\\/g, "/");
}

function splitAstroFile(source: string): {
  frontmatter: string;
  template: string;
  templateOffset: number;
} {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) {
    return { frontmatter: "", template: source, templateOffset: 0 };
  }
  return {
    frontmatter: match[1] ?? "",
    template: source.slice(match[0].length),
    templateOffset: match[0].length,
  };
}

function extractCvaVariants(
  sourceText: string,
  filename: string,
  lineStarts: readonly number[],
): {
  exports: string[];
  variants: string[];
  firstExportLine: number;
} {
  const parsed = parseSync(filename, sourceText);
  const exports = new Set<string>();
  const variants = new Set<string>();
  let firstExportLine = 1;

  for (const exp of parsed.module.staticExports) {
    if (firstExportLine === 1) {
      firstExportLine = offsetToLine(lineStarts, exp.start);
    }
    for (const entry of exp.entries) {
      if (entry.exportName.name) {
        exports.add(entry.exportName.name);
      }
    }
  }

  const visitor = new Visitor({
    CallExpression(node) {
      if (node.callee.type !== "Identifier" || node.callee.name !== "cva") {
        return;
      }
      const optionsArg = node.arguments[1];
      if (!optionsArg || optionsArg.type !== "ObjectExpression") {
        return;
      }
      for (const prop of optionsArg.properties) {
        if (
          prop.type === "Property" &&
          prop.key.type === "Identifier" &&
          prop.key.name === "variants" &&
          prop.value.type === "ObjectExpression"
        ) {
          for (const variantGroup of prop.value.properties) {
            if (variantGroup.type !== "Property") {
              continue;
            }
            const groupName =
              variantGroup.key.type === "Identifier"
                ? variantGroup.key.name
                : variantGroup.key.type === "Literal"
                  ? String(variantGroup.key.value)
                  : undefined;
            if (!groupName || variantGroup.value.type !== "ObjectExpression") {
              continue;
            }
            for (const opt of variantGroup.value.properties) {
              if (opt.type !== "Property") {
                continue;
              }
              const optName =
                opt.key.type === "Identifier"
                  ? opt.key.name
                  : opt.key.type === "Literal"
                    ? String(opt.key.value)
                    : undefined;
              if (optName) {
                variants.add(`${groupName}:${optName}`);
              }
            }
          }
        }
      }
    },
  });

  visitor.visit(parsed.program);

  return {
    exports: [...exports].toSorted(),
    variants: [...variants].toSorted(),
    firstExportLine,
  };
}

export interface PrimitiveScanResult {
  record: PrimitiveRecord;
  definedInlineTokens: string[];
}

/**
 * Scans a UI primitive file (e.g. src/components/ui/button.tsx) using oxc-parser.
 */
export function scanPrimitiveFile(rootDir: string, absPath: string): PrimitiveScanResult {
  const source = readFileSync(absPath, "utf8");
  const lineStarts = buildLineIndex(source);
  const relPath = normalizeRelPath(rootDir, absPath);
  const name = path.basename(absPath, path.extname(absPath));
  const { exports, variants, firstExportLine } = extractCvaVariants(source, absPath, lineStarts);
  const definedInlineTokens = extractInlineTokenAssignments(source);

  return {
    record: {
      name,
      file: relPath,
      line: firstExportLine,
      exports,
      variants,
      usageCount: 0,
    },
    definedInlineTokens,
  };
}

interface LocatedMatch {
  value: string;
  line: number;
}

export interface FileScanContribution {
  record: ScannedFileRecord;
  arbitraryValues: LocatedMatch[];
  classTokens: LocatedMatch[];
  tokenReferences: TokenReferenceRecord[];
  definedInlineTokens: string[];
}

function extractInlineTokenAssignments(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(/["'](--[a-zA-Z0-9_-]+)["']\s*:/g)) {
    if (match[1]) {
      found.add(match[1]);
    }
  }
  for (const match of source.matchAll(/style\s*=\s*["'][^"']*?(--[a-zA-Z0-9_-]+)\s*:/g)) {
    if (match[1]) {
      found.add(match[1]);
    }
  }
  return [...found];
}

function extractSourceTokenReferences(
  source: string,
  relPath: string,
  lineStarts: readonly number[],
): TokenReferenceRecord[] {
  const byToken = new Map<string, number[]>();
  const cleaned = stripCommentsPreservingLines(source, true);

  const pushRef = (token: string, offset: number) => {
    const line = offsetToLine(lineStarts, offset);
    const list = byToken.get(token) ?? [];
    list.push(line);
    byToken.set(token, list);
  };

  for (const match of cleaned.matchAll(/\bvar\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g)) {
    if (match[1]) {
      pushRef(match[1], match.index ?? 0);
    }
  }
  for (const match of cleaned.matchAll(TW_V4_VAR_SHORTHAND_REGEX)) {
    if (match[1]) {
      pushRef(match[1], match.index ?? 0);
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

function extractClassTokensFromMarkup(
  markup: string,
  baseOffset: number,
  lineStarts: readonly number[],
): LocatedMatch[] {
  const tokens: LocatedMatch[] = [];
  const attrRegex = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/g;
  for (const match of markup.matchAll(attrRegex)) {
    const raw = match[1] ?? match[2] ?? match[3] ?? "";
    const line = offsetToLine(lineStarts, baseOffset + (match.index ?? 0));
    for (const part of raw.split(/\s+/)) {
      if (part.length > 0 && !part.includes("${")) {
        tokens.push({ value: part, line });
      }
    }
  }
  return tokens;
}

function extractUiImportName(specifier: string, uiDirNorm: string): string | undefined {
  const normalized = specifier.replace(/\\/g, "/");
  const tail = uiDirNorm.replace(/^src\//, "");
  const patterns = [
    new RegExp(`(?:^|/)${tail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/([^/.]+)`),
    /(?:^|\/)ui\/([^/.]+)/,
  ];
  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    if (match?.[1]) {
      return match[1];
    }
  }
  return undefined;
}

/**
 * Scans a business source file (.ts/.tsx/.js/.jsx/.astro) with oxc-parser and exact line mapping.
 */
export function scanSourceFile(
  rootDir: string,
  absPath: string,
  uiDirNorm: string,
  knownPrimitives: ReadonlySet<string>,
): FileScanContribution {
  const source = readFileSync(absPath, "utf8");
  const lineStarts = buildLineIndex(source);
  const relPath = normalizeRelPath(rootDir, absPath);
  const lines = source.length === 0 ? 0 : lineStarts.length;
  const isAstro = absPath.endsWith(".astro");

  const uiImports = new Set<string>();
  const rawInteractiveTags: Record<string, number> = {};
  const rawInteractiveTagLines: Record<string, number[]> = {};
  let useStateCount = 0;
  let firstUseStateLine: number | undefined;
  let inlineStyleCount = 0;
  const classTokens: LocatedMatch[] = [];

  const recordRawTag = (tag: string, offset: number) => {
    if (RAW_INTERACTIVE_TAGS.has(tag)) {
      rawInteractiveTags[tag] = (rawInteractiveTags[tag] ?? 0) + 1;
      const list = rawInteractiveTagLines[tag] ?? [];
      list.push(offsetToLine(lineStarts, offset));
      rawInteractiveTagLines[tag] = list;
    }
  };

  if (isAstro) {
    const { frontmatter, template, templateOffset } = splitAstroFile(source);
    if (frontmatter.trim().length > 0) {
      const parsed = parseSync(`${absPath}.ts`, frontmatter);
      for (const imp of parsed.module.staticImports) {
        const prim = extractUiImportName(imp.moduleRequest.value, uiDirNorm);
        if (prim && knownPrimitives.has(prim)) {
          uiImports.add(prim);
        }
      }
    }
    for (const match of template.matchAll(/<(button|input|select|textarea|table)\b/g)) {
      if (match[1]) {
        recordRawTag(match[1], templateOffset + (match.index ?? 0));
      }
    }
    inlineStyleCount = [...template.matchAll(/\bstyle\s*=\s*["'{]/g)].length;
    classTokens.push(...extractClassTokensFromMarkup(template, templateOffset, lineStarts));
  } else {
    const parsed = parseSync(absPath, source);
    for (const imp of parsed.module.staticImports) {
      const prim = extractUiImportName(imp.moduleRequest.value, uiDirNorm);
      if (prim && knownPrimitives.has(prim)) {
        uiImports.add(prim);
      }
    }

    const visitor = new Visitor({
      CallExpression(node) {
        const isUseState =
          (node.callee.type === "Identifier" && node.callee.name === "useState") ||
          (node.callee.type === "MemberExpression" &&
            node.callee.property.type === "Identifier" &&
            node.callee.property.name === "useState");
        if (isUseState) {
          useStateCount += 1;
          if (firstUseStateLine === undefined) {
            firstUseStateLine = offsetToLine(lineStarts, node.start);
          }
        }
      },
      JSXOpeningElement(node) {
        if (node.name.type === "JSXIdentifier") {
          recordRawTag(node.name.name, node.start);
        }
        for (const attr of node.attributes) {
          if (attr.type !== "JSXAttribute" || attr.name.type !== "JSXIdentifier") {
            continue;
          }
          if (attr.name.name === "style") {
            inlineStyleCount += 1;
          }
        }
      },
    });
    visitor.visit(parsed.program);
    // Extract class/className tokens once from source with exact lines (covers literals and template literals)
    classTokens.push(...extractClassTokensFromMarkup(source, 0, lineStarts));
  }

  const cleanedForArb = stripCommentsPreservingLines(source, !isAstro);
  const arbitraryValues: LocatedMatch[] = [];
  for (const match of cleanedForArb.matchAll(ARBITRARY_TW_REGEX)) {
    arbitraryValues.push({
      value: match[0],
      line: offsetToLine(lineStarts, match.index ?? 0),
    });
  }

  return {
    record: {
      file: relPath,
      lines,
      uiImports: [...uiImports].toSorted(),
      rawInteractiveTags,
      rawInteractiveTagLines,
      useStateCount,
      ...(firstUseStateLine !== undefined ? { firstUseStateLine } : {}),
      inlineStyleCount,
    },
    arbitraryValues,
    classTokens,
    tokenReferences: extractSourceTokenReferences(source, relPath, lineStarts),
    definedInlineTokens: extractInlineTokenAssignments(source),
  };
}
