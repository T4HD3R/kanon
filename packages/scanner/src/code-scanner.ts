import { readFileSync } from "node:fs";
import path from "node:path";
import type { PrimitiveRecord, ScannedFileRecord, TokenReferenceRecord } from "@kanon/core";
import { parseSync, Visitor } from "oxc-parser";
import { type PathAliasMapping, resolveAliasSpecifier } from "./config-discovery.js";
import { type InlineIgnoreMap, isRuleIgnoredAtLine, parseInlineIgnores } from "./ignore.js";
import { buildLineIndex, offsetToLine, stripCommentsPreservingLines } from "./line-index.js";

const RAW_INTERACTIVE_TAGS = new Set(["button", "input", "select", "textarea", "table"]);
const ARBITRARY_TW_REGEX =
  /\b(?:[a-z0-9-]+:)*(?:text|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min-w|max-w|min-h|max-h|gap|rounded|bg|border|leading|tracking)-\[[^\]]+\]/g;
const TW_V4_VAR_SHORTHAND_REGEX =
  /\b(?:[a-z0-9-]+:)*(?:bg|text|border|ring|outline|fill|stroke|from|via|to|shadow|decoration|accent|caret|divide)-\((--[a-zA-Z0-9_-]+)\)/g;

const CLASS_HELPER_NAMES = new Set(["cn", "clsx", "cx", "twMerge", "classNames", "classnames"]);
const VARIANT_HELPER_NAMES = new Set(["cva", "tv"]);

function normalizeRelPath(rootDir: string, absPath: string): string {
  return path.relative(rootDir, absPath).replace(/\\/g, "/");
}

function toPosix(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

function stripExt(name: string): string {
  return name.replace(/\.(?:tsx|ts|jsx|js|mjs|cjs)$/, "");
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

function extractVariantsFromObject(optionsArg: unknown, variants: Set<string>): void {
  if (!optionsArg || typeof optionsArg !== "object") {
    return;
  }
  const obj = optionsArg as { type?: string; properties?: Array<Record<string, unknown>> };
  if (obj.type !== "ObjectExpression" || !Array.isArray(obj.properties)) {
    return;
  }
  for (const prop of obj.properties) {
    const key = prop["key"] as { type?: string; name?: string } | undefined;
    const val = prop["value"] as
      | { type?: string; properties?: Array<Record<string, unknown>> }
      | undefined;
    if (
      prop["type"] === "Property" &&
      key?.type === "Identifier" &&
      key.name === "variants" &&
      val?.type === "ObjectExpression" &&
      Array.isArray(val.properties)
    ) {
      for (const variantGroup of val.properties) {
        if (variantGroup["type"] !== "Property") {
          continue;
        }
        const vgKey = variantGroup["key"] as
          | { type?: string; name?: string; value?: unknown }
          | undefined;
        const groupName =
          vgKey?.type === "Identifier"
            ? vgKey.name
            : vgKey?.type === "Literal"
              ? String(vgKey.value)
              : undefined;
        const vgVal = variantGroup["value"] as
          | { type?: string; properties?: Array<Record<string, unknown>> }
          | undefined;
        if (!groupName || vgVal?.type !== "ObjectExpression" || !Array.isArray(vgVal.properties)) {
          continue;
        }
        for (const opt of vgVal.properties) {
          if (opt["type"] !== "Property") {
            continue;
          }
          const optKey = opt["key"] as
            | { type?: string; name?: string; value?: unknown }
            | undefined;
          const optName =
            optKey?.type === "Identifier"
              ? optKey.name
              : optKey?.type === "Literal"
                ? String(optKey.value)
                : undefined;
          if (optName) {
            variants.add(`${groupName}:${optName}`);
          }
        }
      }
    }
  }
}

function extractPrimitiveMeta(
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
      if (node.callee.type !== "Identifier") {
        return;
      }
      if (node.callee.name === "cva") {
        extractVariantsFromObject(node.arguments[1], variants);
      } else if (node.callee.name === "tv") {
        extractVariantsFromObject(node.arguments[0], variants);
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
 * Scans a UI primitive file (e.g. src/components/ui/button.tsx) using oxc-parser,
 * extracting exports and both `cva(...)` and `tv(...)` variant definitions.
 */
export function scanPrimitiveFile(rootDir: string, absPath: string): PrimitiveScanResult {
  const source = readFileSync(absPath, "utf8");
  const lineStarts = buildLineIndex(source);
  const relPath = normalizeRelPath(rootDir, absPath);
  const name = path.basename(absPath, path.extname(absPath));
  const { exports, variants, firstExportLine } = extractPrimitiveMeta(source, absPath, lineStarts);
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

export interface UiImportContext {
  rootDir: string;
  uiDirAbs: string;
  uiDirNorm: string;
  uiImportAliases: readonly string[];
  pathAliases: readonly PathAliasMapping[];
  knownPrimitives: ReadonlySet<string>;
  /** Export symbol name -> primitive file name (e.g. "CardHeader" -> "card"). */
  exportToPrimitive: ReadonlyMap<string, string>;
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
  ignoredGodView: boolean;
  ignoredStateSoup: boolean;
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
  ignores: InlineIgnoreMap,
): TokenReferenceRecord[] {
  const byToken = new Map<string, number[]>();
  const cleaned = stripCommentsPreservingLines(source, true);

  const pushRef = (token: string, offset: number) => {
    const line = offsetToLine(lineStarts, offset);
    if (isRuleIgnoredAtLine(ignores, line, "kanon/undefined-token")) {
      return;
    }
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
  ignores: InlineIgnoreMap,
): LocatedMatch[] {
  const tokens: LocatedMatch[] = [];
  const attrRegex = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/g;
  for (const match of markup.matchAll(attrRegex)) {
    const raw = match[1] ?? match[2] ?? match[3] ?? "";
    const line = offsetToLine(lineStarts, baseOffset + (match.index ?? 0));
    if (isRuleIgnoredAtLine(ignores, line, "kanon/shadow-ui")) {
      continue;
    }
    for (const part of raw.split(/\s+/)) {
      if (part.length > 0 && !part.includes("${")) {
        tokens.push({ value: part, line });
      }
    }
  }
  return tokens;
}

function getCalleeName(callee: unknown): string | undefined {
  if (!callee || typeof callee !== "object") {
    return undefined;
  }
  const node = callee as {
    type?: string;
    name?: string;
    property?: { type?: string; name?: string };
  };
  if (node.type === "Identifier") {
    return node.name;
  }
  if (node.type === "MemberExpression" && node.property?.type === "Identifier") {
    return node.property.name;
  }
  return undefined;
}

function collectClassTokensFromAstNode(
  node: unknown,
  lineStarts: readonly number[],
  ignores: InlineIgnoreMap,
  seenKeys: Set<string>,
  out: LocatedMatch[],
  objectKeysAreClasses: boolean,
): void {
  if (!node || typeof node !== "object") {
    return;
  }
  const ast = node as Record<string, unknown>;
  const type = ast["type"];
  const start = typeof ast["start"] === "number" ? ast["start"] : 0;

  const emitString = (raw: string, offset: number) => {
    const line = offsetToLine(lineStarts, offset);
    if (isRuleIgnoredAtLine(ignores, line, "kanon/shadow-ui")) {
      return;
    }
    for (const part of raw.split(/\s+/)) {
      if (part.length === 0) {
        continue;
      }
      const dedupeKey = `${offset}:${part}`;
      if (seenKeys.has(dedupeKey)) {
        continue;
      }
      seenKeys.add(dedupeKey);
      out.push({ value: part, line });
    }
  };

  if (type === "Literal" && typeof ast["value"] === "string") {
    emitString(ast["value"], start);
    return;
  }

  if (type === "JSXExpressionContainer") {
    collectClassTokensFromAstNode(
      ast["expression"],
      lineStarts,
      ignores,
      seenKeys,
      out,
      objectKeysAreClasses,
    );
    return;
  }

  if (type === "TemplateLiteral") {
    const quasis = ast["quasis"];
    if (Array.isArray(quasis)) {
      for (const q of quasis) {
        const quasi = q as { start?: number; value?: { raw?: string } };
        if (typeof quasi.value?.raw === "string") {
          emitString(quasi.value.raw, quasi.start ?? start);
        }
      }
    }
    const expressions = ast["expressions"];
    if (Array.isArray(expressions)) {
      for (const expr of expressions) {
        collectClassTokensFromAstNode(
          expr,
          lineStarts,
          ignores,
          seenKeys,
          out,
          objectKeysAreClasses,
        );
      }
    }
    return;
  }

  if (type === "ConditionalExpression") {
    collectClassTokensFromAstNode(
      ast["consequent"],
      lineStarts,
      ignores,
      seenKeys,
      out,
      objectKeysAreClasses,
    );
    collectClassTokensFromAstNode(
      ast["alternate"],
      lineStarts,
      ignores,
      seenKeys,
      out,
      objectKeysAreClasses,
    );
    return;
  }

  if (
    type === "TSAsExpression" ||
    type === "TSSatisfiesExpression" ||
    type === "TSNonNullExpression" ||
    type === "ParenthesizedExpression"
  ) {
    collectClassTokensFromAstNode(
      ast["expression"],
      lineStarts,
      ignores,
      seenKeys,
      out,
      objectKeysAreClasses,
    );
    return;
  }

  if (type === "LogicalExpression") {
    const operator = ast["operator"];
    // In `cond && "cf-panel"`, `left` is a boolean condition, not a class list
    if (operator !== "&&") {
      collectClassTokensFromAstNode(
        ast["left"],
        lineStarts,
        ignores,
        seenKeys,
        out,
        objectKeysAreClasses,
      );
    }
    collectClassTokensFromAstNode(
      ast["right"],
      lineStarts,
      ignores,
      seenKeys,
      out,
      objectKeysAreClasses,
    );
    return;
  }

  if (type === "BinaryExpression") {
    // Only string concatenation (`+`) produces class names; comparisons like `status === "panel"` do not
    if (ast["operator"] === "+") {
      collectClassTokensFromAstNode(
        ast["left"],
        lineStarts,
        ignores,
        seenKeys,
        out,
        objectKeysAreClasses,
      );
      collectClassTokensFromAstNode(
        ast["right"],
        lineStarts,
        ignores,
        seenKeys,
        out,
        objectKeysAreClasses,
      );
    }
    return;
  }

  if (type === "ArrayExpression") {
    const elements = ast["elements"];
    if (Array.isArray(elements)) {
      for (const el of elements) {
        collectClassTokensFromAstNode(el, lineStarts, ignores, seenKeys, out, objectKeysAreClasses);
      }
    }
    return;
  }

  if (type === "ObjectExpression") {
    const properties = ast["properties"];
    if (!Array.isArray(properties)) {
      return;
    }
    for (const p of properties) {
      const prop = p as Record<string, unknown>;
      if (prop["type"] !== "Property") {
        continue;
      }
      if (objectKeysAreClasses) {
        const key = prop["key"] as
          | { type?: string; value?: unknown; name?: string; start?: number }
          | undefined;
        if (key?.type === "Literal" && typeof key.value === "string") {
          emitString(key.value, key.start ?? start);
        } else if (
          key?.type === "Identifier" &&
          typeof key.name === "string" &&
          !prop["computed"]
        ) {
          emitString(key.name, key.start ?? start);
        }
      } else {
        collectClassTokensFromAstNode(prop["value"], lineStarts, ignores, seenKeys, out, false);
      }
    }
    return;
  }

  if (type === "CallExpression") {
    const calleeName = getCalleeName(ast["callee"]);
    const args = ast["arguments"];
    if (!Array.isArray(args)) {
      return;
    }
    if (calleeName && CLASS_HELPER_NAMES.has(calleeName)) {
      for (const arg of args) {
        collectClassTokensFromAstNode(arg, lineStarts, ignores, seenKeys, out, true);
      }
    } else if (calleeName && VARIANT_HELPER_NAMES.has(calleeName)) {
      for (const arg of args) {
        collectClassTokensFromAstNode(arg, lineStarts, ignores, seenKeys, out, false);
      }
    }
  }
}

function matchPathAgainstUiDir(
  candidateAbs: string,
  importedNames: readonly string[],
  ctx: UiImportContext,
): string[] {
  const rel = toPosix(path.relative(ctx.uiDirAbs, candidateAbs));
  const matched: string[] = [];

  // Direct barrel import (e.g. `@/components/ui` or `@/components/ui/index`)
  if (rel === "" || rel === "." || /^index(?:\.[tj]sx?)?$/.test(rel)) {
    for (const name of importedNames) {
      const prim = ctx.exportToPrimitive.get(name);
      if (prim) {
        matched.push(prim);
      }
    }
    return matched;
  }

  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return matched;
  }

  const firstSeg = stripExt(rel.split("/")[0] ?? "");
  if (firstSeg && ctx.knownPrimitives.has(firstSeg)) {
    matched.push(firstSeg);
  }
  return matched;
}

function resolveUiPrimitivesFromImport(
  specifier: string,
  importedNames: readonly string[],
  sourceAbsPath: string,
  ctx: UiImportContext,
): string[] {
  const normSpec = toPosix(specifier);
  const found = new Set<string>();

  // 1. Explicit UI import aliases (from components.json / config.uiImportAliases)
  for (const rawAlias of ctx.uiImportAliases) {
    const alias = toPosix(rawAlias);
    if (!alias) {
      continue;
    }
    const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const isAliasBarrel =
      normSpec === alias || new RegExp(`^${escapedAlias}/index(?:\\.[tj]sx?)?$`).test(normSpec);
    if (isAliasBarrel) {
      for (const name of importedNames) {
        const prim = ctx.exportToPrimitive.get(name);
        if (prim) {
          found.add(prim);
        }
      }
    } else if (normSpec.startsWith(`${alias}/`)) {
      const rest = normSpec.slice(alias.length + 1);
      const firstSeg = stripExt(rest.split("/")[0] ?? "");
      if (firstSeg && ctx.knownPrimitives.has(firstSeg)) {
        found.add(firstSeg);
      }
    }
  }
  if (found.size > 0) {
    return [...found];
  }

  // 2. TypeScript tsconfig.json paths aliases
  const aliasTargets = resolveAliasSpecifier(normSpec, ctx.pathAliases);
  for (const relTarget of aliasTargets) {
    const candidateAbs = path.resolve(ctx.rootDir, relTarget);
    for (const prim of matchPathAgainstUiDir(candidateAbs, importedNames, ctx)) {
      found.add(prim);
    }
  }
  if (found.size > 0) {
    return [...found];
  }

  // 3. Relative filesystem imports
  if (normSpec.startsWith(".")) {
    const candidateAbs = path.resolve(path.dirname(sourceAbsPath), normSpec);
    for (const prim of matchPathAgainstUiDir(candidateAbs, importedNames, ctx)) {
      found.add(prim);
    }
    if (found.size > 0) {
      return [...found];
    }
  }

  // 4. Fallback suffix match (when tsconfig/components.json are absent)
  const tail = ctx.uiDirNorm.replace(/^src\//, "");
  const escapedTail = tail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const barrelRegex = new RegExp(`(?:^|/)${escapedTail}(?:/index(?:\\.[tj]sx?)?)?$`);
  if (barrelRegex.test(normSpec)) {
    for (const name of importedNames) {
      const prim = ctx.exportToPrimitive.get(name);
      if (prim) {
        found.add(prim);
      }
    }
    return [...found];
  }

  const subPattern = new RegExp(`(?:^|/)${escapedTail}/([^/]+)$`);
  const match = normSpec.match(subPattern);
  const prim = match?.[1] ? stripExt(match[1]) : undefined;
  if (prim && ctx.knownPrimitives.has(prim)) {
    found.add(prim);
  }

  return [...found];
}

function collectStaticImportNames(
  entries: ReadonlyArray<{ importName: { name?: string | null } }>,
): string[] {
  const names: string[] = [];
  for (const entry of entries) {
    if (entry.importName.name) {
      names.push(entry.importName.name);
    }
  }
  return names;
}

function stripHtmlCommentsPreservingLines(markup: string): string {
  return markup.replace(/<!--[\s\S]*?-->/g, (match) => match.replace(/[^\n]/g, " "));
}

function recordReExportedUiPrimitives(
  parsed: ReturnType<typeof parseSync>,
  absPath: string,
  ctx: UiImportContext,
  uiImports: Set<string>,
): void {
  for (const exp of parsed.module.staticExports) {
    const byModule = new Map<string, string[]>();
    for (const entry of exp.entries) {
      const req = entry.moduleRequest?.value;
      if (!req) {
        continue;
      }
      const list = byModule.get(req) ?? [];
      if (entry.importName.name) {
        list.push(entry.importName.name);
      }
      byModule.set(req, list);
    }
    for (const [spec, names] of byModule) {
      for (const prim of resolveUiPrimitivesFromImport(spec, names, absPath, ctx)) {
        uiImports.add(prim);
      }
    }
  }
}

/**
 * Scans a business source file (.ts/.tsx/.js/.jsx/.astro) with oxc-parser,
 * AST-based class extraction, barrel/alias UI import resolution, and reasoned inline ignores.
 */
export function scanSourceFile(absPath: string, ctx: UiImportContext): FileScanContribution {
  const source = readFileSync(absPath, "utf8");
  const ignores = parseInlineIgnores(source);
  const lineStarts = buildLineIndex(source);
  const relPath = normalizeRelPath(ctx.rootDir, absPath);
  const lines = source.length === 0 ? 0 : lineStarts.length;
  const isAstro = absPath.endsWith(".astro");

  const uiImports = new Set<string>();
  const rawInteractiveTags: Record<string, number> = {};
  const rawInteractiveTagLines: Record<string, number[]> = {};
  let useStateCount = 0;
  let firstUseStateLine: number | undefined;
  let inlineStyleCount = 0;
  const classTokens: LocatedMatch[] = [];
  const seenClassKeys = new Set<string>();
  let cleanedForArb: string;

  const recordRawTag = (tag: string, offset: number) => {
    if (!RAW_INTERACTIVE_TAGS.has(tag)) {
      return;
    }
    const line = offsetToLine(lineStarts, offset);
    if (isRuleIgnoredAtLine(ignores, line, "kanon/shadow-ui")) {
      return;
    }
    rawInteractiveTags[tag] = (rawInteractiveTags[tag] ?? 0) + 1;
    const list = rawInteractiveTagLines[tag] ?? [];
    list.push(line);
    rawInteractiveTagLines[tag] = list;
  };

  if (isAstro) {
    const { frontmatter, template, templateOffset } = splitAstroFile(source);
    if (frontmatter.trim().length > 0) {
      const parsed = parseSync(`${absPath}.ts`, frontmatter);
      for (const imp of parsed.module.staticImports) {
        const importedNames = collectStaticImportNames(imp.entries);
        for (const prim of resolveUiPrimitivesFromImport(
          imp.moduleRequest.value,
          importedNames,
          absPath,
          ctx,
        )) {
          uiImports.add(prim);
        }
      }
      recordReExportedUiPrimitives(parsed, absPath, ctx, uiImports);
    }
    const cleanedTemplate = stripHtmlCommentsPreservingLines(
      stripCommentsPreservingLines(template, false),
    );
    for (const match of cleanedTemplate.matchAll(/<(button|input|select|textarea|table)\b/g)) {
      if (match[1]) {
        recordRawTag(match[1], templateOffset + (match.index ?? 0));
      }
    }
    inlineStyleCount = [...cleanedTemplate.matchAll(/\bstyle\s*=\s*["'{]/g)].length;
    classTokens.push(
      ...extractClassTokensFromMarkup(cleanedTemplate, templateOffset, lineStarts, ignores),
    );
    const cleanedFrontmatter = stripCommentsPreservingLines(source.slice(0, templateOffset), true);
    cleanedForArb = `${cleanedFrontmatter}${cleanedTemplate}`;
  } else {
    const parsed = parseSync(absPath, source);
    for (const imp of parsed.module.staticImports) {
      const importedNames = collectStaticImportNames(imp.entries);
      for (const prim of resolveUiPrimitivesFromImport(
        imp.moduleRequest.value,
        importedNames,
        absPath,
        ctx,
      )) {
        uiImports.add(prim);
      }
    }
    recordReExportedUiPrimitives(parsed, absPath, ctx, uiImports);

    const visitor = new Visitor({
      CallExpression(node) {
        const calleeName = getCalleeName(node.callee);
        if (calleeName === "useState") {
          useStateCount += 1;
          if (firstUseStateLine === undefined) {
            firstUseStateLine = offsetToLine(lineStarts, node.start);
          }
        }
        if (
          calleeName &&
          (CLASS_HELPER_NAMES.has(calleeName) || VARIANT_HELPER_NAMES.has(calleeName))
        ) {
          collectClassTokensFromAstNode(
            node,
            lineStarts,
            ignores,
            seenClassKeys,
            classTokens,
            CLASS_HELPER_NAMES.has(calleeName),
          );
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
          } else if (attr.name.name === "className" || attr.name.name === "class") {
            collectClassTokensFromAstNode(
              attr.value,
              lineStarts,
              ignores,
              seenClassKeys,
              classTokens,
              true,
            );
          }
        }
      },
    });
    visitor.visit(parsed.program);
    cleanedForArb = stripCommentsPreservingLines(source, true);
  }

  const arbitraryValues: LocatedMatch[] = [];
  for (const match of cleanedForArb.matchAll(ARBITRARY_TW_REGEX)) {
    const line = offsetToLine(lineStarts, match.index ?? 0);
    if (isRuleIgnoredAtLine(ignores, line, "kanon/repeated-arbitrary-value")) {
      continue;
    }
    arbitraryValues.push({
      value: match[0],
      line,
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
    tokenReferences: extractSourceTokenReferences(source, relPath, lineStarts, ignores),
    definedInlineTokens: extractInlineTokenAssignments(source),
    ignoredGodView:
      isRuleIgnoredAtLine(ignores, 1, "kanon/god-view") ||
      isRuleIgnoredAtLine(ignores, 2, "kanon/god-view"),
    ignoredStateSoup:
      firstUseStateLine !== undefined &&
      isRuleIgnoredAtLine(ignores, firstUseStateLine, "kanon/state-soup"),
  };
}
