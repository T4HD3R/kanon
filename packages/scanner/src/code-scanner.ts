import { readFileSync } from "node:fs";
import path from "node:path";
import type {
  InvalidIgnoreRecord,
  PrimitiveRecord,
  RawTagHint,
  RawTagOccurrence,
  ScannedFileRecord,
  SourceLocation,
  TokenReferenceRecord,
} from "@kanon-ui/core";
import { parseSync, Visitor } from "oxc-parser";
import { type PathAliasMapping, resolveAliasSpecifier } from "./config-discovery.js";
import {
  type InlineIgnoreMap,
  isRuleIgnoredAtLine,
  type ParsedInlineIgnores,
  parseInlineIgnoresDetailed,
  parseInlineIgnoresFromComments,
} from "./ignore.js";
import {
  buildLineIndex,
  maskSpansPreservingLines,
  offsetToLine,
  offsetToPosition,
  spanToLocation,
  stripCommentsPreservingLines,
} from "./line-index.js";

const RAW_INTERACTIVE_TAGS = new Set(["button", "input", "select", "textarea", "table"]);
const SKIPPED_INPUT_TYPES = new Set(["hidden", "file", "color", "range"]);
const NON_PRIMITIVE_BASENAMES = new Set(["index", "utils", "types", "constants", "helpers"]);
const ARBITRARY_TW_REGEX =
  /\b(?:[a-z0-9-]+:)*(?:text|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min-w|max-w|min-h|max-h|gap|rounded|bg|border|leading|tracking)-\[[^\]]+\]/g;
// Matches all Tailwind v4 CSS-variable utility shorthands including spacing/sizing/type hints
// (e.g. `bg-(--surface)`, `p-(--pad)`, `border-t-(--line)`, `text-(length:--step-0)`)
const TW_V4_VAR_SHORTHAND_REGEX =
  /\b(?:[a-z0-9-]+:)*[a-z][a-z0-9-]*-\((?:[a-z-]+:)?(--[a-zA-Z0-9_-]+)\)/g;

const CLASS_HELPER_NAMES = new Set(["cn", "clsx", "cx", "twMerge", "classNames", "classnames"]);
const VARIANT_HELPER_NAMES = new Set(["cva", "tv"]);
const REACT_COMPONENT_WRAPPERS = new Set(["forwardRef", "memo"]);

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

function unwrapTsExpression(node: unknown): Record<string, unknown> | undefined {
  let cursor = node as Record<string, unknown> | undefined;
  while (
    cursor &&
    typeof cursor === "object" &&
    (cursor["type"] === "TSAsExpression" ||
      cursor["type"] === "TSSatisfiesExpression" ||
      cursor["type"] === "TSNonNullExpression" ||
      cursor["type"] === "ParenthesizedExpression")
  ) {
    cursor = cursor["expression"] as Record<string, unknown> | undefined;
  }
  return cursor;
}

function extractObjectLiteralKeys(node: unknown): string[] {
  const unwrapped = unwrapTsExpression(node);
  if (!unwrapped || unwrapped["type"] !== "ObjectExpression") {
    return [];
  }
  const properties = unwrapped["properties"];
  if (!Array.isArray(properties)) {
    return [];
  }
  const keys: string[] = [];
  for (const p of properties) {
    const prop = p as Record<string, unknown>;
    if (prop["type"] !== "Property" || prop["computed"] === true) {
      continue;
    }
    const key = prop["key"] as { type?: string; name?: string; value?: unknown } | undefined;
    if (key?.type === "Identifier" && typeof key.name === "string") {
      keys.push(key.name);
    } else if (key?.type === "Literal" && typeof key.value === "string" && key.value.length > 0) {
      keys.push(key.value);
    }
  }
  return keys;
}

function typeAnnotationReferencesName(node: unknown, targetName: string): boolean {
  if (!node || typeof node !== "object") {
    return false;
  }
  const ast = node as Record<string, unknown>;
  if (ast["type"] === "TSTypeAnnotation") {
    return typeAnnotationReferencesName(ast["typeAnnotation"], targetName);
  }
  if (ast["type"] === "TSTypeReference") {
    const typeName = ast["typeName"] as { type?: string; name?: string } | undefined;
    if (typeName?.type === "Identifier" && typeName.name === targetName) {
      return true;
    }
  }
  if (ast["type"] === "TSIntersectionType" || ast["type"] === "TSUnionType") {
    const types = ast["types"];
    if (Array.isArray(types)) {
      return types.some((t) => typeAnnotationReferencesName(t, targetName));
    }
  }
  return false;
}

function getJsxAttrStringValue(attr: Record<string, unknown>): string | undefined {
  const val = attr["value"] as Record<string, unknown> | null | undefined;
  if (!val) {
    return undefined;
  }
  if (val["type"] === "Literal" && typeof val["value"] === "string") {
    return val["value"];
  }
  if (val["type"] === "JSXExpressionContainer") {
    const expr = unwrapTsExpression(val["expression"]);
    if (expr?.["type"] === "Literal" && typeof expr["value"] === "string") {
      return expr["value"];
    }
  }
  return undefined;
}

function shouldSkipRawInput(attributes: ReadonlyArray<Record<string, unknown>>): boolean {
  for (const attr of attributes) {
    if (attr["type"] === "JSXSpreadAttribute") {
      const arg = attr["argument"] as Record<string, unknown> | undefined;
      if (arg?.["type"] === "CallExpression") {
        const calleeName = getCalleeName(arg["callee"]);
        if (calleeName === "getInputProps") {
          return true;
        }
      }
      continue;
    }
    if (attr["type"] === "JSXAttribute") {
      const nameNode = attr["name"] as { type?: string; name?: string } | undefined;
      if (nameNode?.type === "JSXIdentifier" && nameNode.name === "type") {
        const val = getJsxAttrStringValue(attr)?.toLowerCase();
        if (val && SKIPPED_INPUT_TYPES.has(val)) {
          return true;
        }
      }
    }
  }
  return false;
}

function inferButtonHint(attributes: ReadonlyArray<Record<string, unknown>>): RawTagHint {
  let hasToggleAttr = false;
  for (const attr of attributes) {
    if (attr["type"] !== "JSXAttribute") {
      continue;
    }
    const nameNode = attr["name"] as { type?: string; name?: string } | undefined;
    if (nameNode?.type !== "JSXIdentifier") {
      continue;
    }
    const name = nameNode.name;
    if (name === "role") {
      const roleVal = getJsxAttrStringValue(attr)?.toLowerCase();
      if (roleVal === "tab") {
        return "tab";
      }
      if (roleVal === "radio") {
        return "radio";
      }
    }
    if (
      name === "aria-pressed" ||
      name === "aria-selected" ||
      name === "data-active" ||
      name === "data-state"
    ) {
      hasToggleAttr = true;
    }
  }
  return hasToggleAttr ? "toggle" : "button";
}

function collectCssSelfDeclarationsFromText(text: string, out: Set<string>): void {
  for (const match of text.matchAll(/(?<![a-zA-Z0-9_-])(--[a-zA-Z0-9_-]+)\s*:/g)) {
    if (match[1]) {
      out.add(match[1]);
    }
  }
}

interface RawModuleImportSpec {
  spec: string;
  names: string[];
}

interface LocatedTokenSpan {
  token: string;
  startOffset: number;
  endOffset: number;
}

function collectTwVarShorthandInSlice(
  rawSlice: string,
  baseOffset: number,
  out: LocatedTokenSpan[],
): void {
  if (!rawSlice.includes("--")) {
    return;
  }
  for (const match of rawSlice.matchAll(TW_V4_VAR_SHORTHAND_REGEX)) {
    const token = match[1];
    if (token) {
      const startOffset = baseOffset + (match.index ?? 0);
      out.push({ token, startOffset, endOffset: startOffset + match[0].length });
    }
  }
}

function extractRawReExportSpecs(parsed: ReturnType<typeof parseSync>): RawModuleImportSpec[] {
  const byModule = new Map<string, string[]>();
  for (const exp of parsed.module.staticExports) {
    for (const entry of exp.entries) {
      if (entry.isType) {
        continue;
      }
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
  }
  return [...byModule.entries()].map(([spec, names]) => ({ spec, names }));
}

function extractPrimitiveMeta(
  sourceText: string,
  filename: string,
  lineStarts: readonly number[],
): {
  exports: string[];
  valuePascalExports: string[];
  variants: string[];
  firstExportLine: number;
  firstExportColumn: number;
  cleanedSource: string;
  parsedIgnores: ParsedInlineIgnores;
  classTokens: LocatedMatch[];
  twVarShorthandHits: LocatedTokenSpan[];
  cssSelfDeclaredInStrings: Set<string>;
  rawImports: RawModuleImportSpec[];
  rawReExports: RawModuleImportSpec[];
} {
  const parsed = parseSync(filename, sourceText);
  const parsedIgnores = parseInlineIgnoresFromComments(lineStarts, parsed.comments);
  const exports = new Set<string>();
  const valuePascalExports = new Set<string>();
  const variants = new Set<string>();
  const classTokens: LocatedMatch[] = [];
  const seenClassKeys = new Set<string>();
  const twVarShorthandHits: LocatedTokenSpan[] = [];
  const cssSelfDeclaredInStrings = new Set<string>();
  const rawImports: RawModuleImportSpec[] = [];
  let firstExportLine = 1;
  let firstExportColumn = 1;
  let foundExport = false;

  for (const imp of parsed.module.staticImports) {
    const { names, allTypeOnly } = collectRuntimeImportNames(imp.entries);
    if (!allTypeOnly) {
      rawImports.push({ spec: imp.moduleRequest.value, names });
    }
  }
  const rawReExports = extractRawReExportSpecs(parsed);

  for (const exp of parsed.module.staticExports) {
    if (!foundExport) {
      const pos = offsetToPosition(lineStarts, exp.start);
      firstExportLine = pos.line;
      firstExportColumn = pos.column;
      foundExport = true;
    }
    for (const entry of exp.entries) {
      const name = entry.exportName.name;
      if (name) {
        exports.add(name);
        if (!entry.isType && /^[A-Z][a-zA-Z0-9]*$/.test(name)) {
          valuePascalExports.add(name);
        }
      } else if (entry.exportName.kind === "Default" && !entry.isType) {
        const localName = entry.localName.name;
        if (localName && /^[A-Z][a-zA-Z0-9]*$/.test(localName)) {
          exports.add(localName);
          valuePascalExports.add(localName);
        }
      }
    }
  }

  const visitor = new Visitor({
    TemplateLiteral(node) {
      const rawText = node.quasis.map((q) => q.value.raw).join(" ");
      if (rawText.includes("--") && rawText.includes(":")) {
        collectCssSelfDeclarationsFromText(rawText, cssSelfDeclaredInStrings);
      }
      for (const q of node.quasis) {
        collectTwVarShorthandInSlice(q.value.raw, q.start + 1, twVarShorthandHits);
      }
    },
    Literal(node) {
      if (typeof node.value === "string") {
        if (node.value.includes("var(") && node.value.includes("--") && node.value.includes(":")) {
          collectCssSelfDeclarationsFromText(node.value, cssSelfDeclaredInStrings);
        }
        const rawSlice = sourceText.slice(node.start + 1, Math.max(node.start + 1, node.end - 1));
        collectTwVarShorthandInSlice(rawSlice, node.start + 1, twVarShorthandHits);
      }
    },
    CallExpression(node) {
      const calleeName = getCalleeName(node.callee);
      if (node.callee.type === "Identifier") {
        if (node.callee.name === "cva") {
          extractVariantsFromObject(node.arguments[1], variants);
        } else if (node.callee.name === "tv") {
          extractVariantsFromObject(node.arguments[0], variants);
        }
      }
      if (
        calleeName &&
        (CLASS_HELPER_NAMES.has(calleeName) || VARIANT_HELPER_NAMES.has(calleeName))
      ) {
        collectClassTokensFromAstNode(
          node,
          lineStarts,
          parsedIgnores.ignores,
          seenClassKeys,
          classTokens,
          CLASS_HELPER_NAMES.has(calleeName),
        );
      }
    },
    JSXOpeningElement(node) {
      for (const attr of node.attributes) {
        if (attr.type !== "JSXAttribute" || attr.name.type !== "JSXIdentifier") {
          continue;
        }
        if (attr.name.name === "className" || attr.name.name === "class") {
          collectClassTokensFromAstNode(
            attr.value,
            lineStarts,
            parsedIgnores.ignores,
            seenClassKeys,
            classTokens,
            true,
          );
        }
      }
    },
  });

  visitor.visit(parsed.program);

  return {
    exports: [...exports].toSorted(),
    valuePascalExports: [...valuePascalExports].toSorted(),
    variants: [...variants].toSorted(),
    firstExportLine,
    firstExportColumn,
    cleanedSource: maskSpansPreservingLines(sourceText, parsed.comments),
    parsedIgnores,
    classTokens,
    twVarShorthandHits,
    cssSelfDeclaredInStrings,
    rawImports,
    rawReExports,
  };
}

export interface PrimitiveScanResult {
  /** Undefined when a file in `uiDir` is not an exported UI component (e.g. `_registry.ts`, `utils.ts`). */
  record?: PrimitiveRecord;
  absPath: string;
  relPath: string;
  classTokens: LocatedMatch[];
  definedInlineTokens: string[];
  tokenReferences: TokenReferenceRecord[];
  invalidIgnores: InvalidIgnoreRecord[];
  rawImports: RawModuleImportSpec[];
  rawReExports: RawModuleImportSpec[];
}

/**
 * Scans a file in `uiDir` in a single oxc-parser pass, extracting exports, `cva`/`tv` variants,
 * class tokens, inter-primitive import specs, inline custom property definitions, and token references.
 * Skips non-component files (`_*`, helpers) from the primitives table.
 */
export function scanPrimitiveFile(rootDir: string, absPath: string): PrimitiveScanResult {
  const source = readFileSync(absPath, "utf8");
  const lineStarts = buildLineIndex(source);
  const relPath = normalizeRelPath(rootDir, absPath);
  const name = path.basename(absPath, path.extname(absPath));
  const {
    exports,
    valuePascalExports,
    variants,
    firstExportLine,
    firstExportColumn,
    cleanedSource,
    parsedIgnores,
    classTokens,
    twVarShorthandHits,
    cssSelfDeclaredInStrings,
    rawImports,
    rawReExports,
  } = extractPrimitiveMeta(source, absPath, lineStarts);
  const { ignores, invalid } = parsedIgnores;
  const definedInlineTokens = extractInlineTokenAssignments(cleanedSource);
  const tokenReferences = extractSourceTokenReferences(
    cleanedSource,
    relPath,
    lineStarts,
    ignores,
    cssSelfDeclaredInStrings,
    twVarShorthandHits,
  );
  const invalidIgnores: InvalidIgnoreRecord[] = invalid.map((inv) => ({
    file: relPath,
    line: inv.line,
    column: inv.column,
    endLine: inv.line,
    endColumn: inv.endColumn,
    directive: inv.directive,
    reason: inv.reason,
  }));

  const isSkippedName = name.startsWith("_") || NON_PRIMITIVE_BASENAMES.has(name.toLowerCase());
  const hasComponentExport = valuePascalExports.length > 0;
  if (isSkippedName || !hasComponentExport) {
    return {
      absPath,
      relPath,
      classTokens,
      definedInlineTokens,
      tokenReferences,
      invalidIgnores,
      rawImports,
      rawReExports,
    };
  }

  return {
    absPath,
    relPath,
    record: {
      name,
      file: relPath,
      line: firstExportLine,
      column: firstExportColumn,
      exports,
      variants,
      usageCount: 0,
    },
    classTokens,
    definedInlineTokens,
    tokenReferences,
    invalidIgnores,
    rawImports,
    rawReExports,
  };
}

/**
 * Resolves inter-primitive dependencies (e.g. `sidebar` -> `skeleton`) from pre-extracted
 * static imports and re-exports without re-reading or re-parsing files from disk.
 */
export function resolvePrimitiveInternalImports(
  rawImports: readonly RawModuleImportSpec[],
  rawReExports: readonly RawModuleImportSpec[],
  absPath: string,
  selfName: string,
  ctx: UiImportContext,
): string[] {
  const uiImports = new Set<string>();
  for (const entry of [...rawImports, ...rawReExports]) {
    for (const prim of resolveUiPrimitivesFromImport(entry.spec, entry.names, absPath, ctx)) {
      if (prim !== selfName) {
        uiImports.add(prim);
      }
    }
  }
  uiImports.delete(selfName);
  return [...uiImports].toSorted();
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
  column: number;
  endLine: number;
  endColumn: number;
  ignoredShadowUi?: boolean;
  ignoredUndefinedUtility?: boolean;
}

export interface FileScanContribution {
  record: ScannedFileRecord;
  arbitraryValues: LocatedMatch[];
  classTokens: LocatedMatch[];
  tokenReferences: TokenReferenceRecord[];
  definedInlineTokens: string[];
  invalidIgnores: InvalidIgnoreRecord[];
  ignoredGodView: boolean;
  ignoredStateSoup: boolean;
}

function extractInlineTokenAssignments(cleanedSource: string): string[] {
  const found = new Set<string>();
  for (const match of cleanedSource.matchAll(/["'](--[a-zA-Z0-9_-]+)["']\s*:/g)) {
    if (match[1]) {
      found.add(match[1]);
    }
  }
  for (const match of cleanedSource.matchAll(/style\s*=\s*["'][^"']*?(--[a-zA-Z0-9_-]+)\s*:/g)) {
    if (match[1]) {
      found.add(match[1]);
    }
  }
  for (const match of cleanedSource.matchAll(/\.setProperty\(\s*["'](--[a-zA-Z0-9_-]+)["']/g)) {
    if (match[1]) {
      found.add(match[1]);
    }
  }
  // Tailwind arbitrary CSS property definitions in class lists (e.g. `[--cell-size:--spacing(8)]`)
  for (const match of cleanedSource.matchAll(/\[(--[a-zA-Z0-9_-]+)\s*:/g)) {
    if (match[1]) {
      found.add(match[1]);
    }
  }
  // Font & theme helpers such as Next.js `localFont({ variable: "--font-calsans" })`
  for (const match of cleanedSource.matchAll(/\bvariable\s*:\s*["'](--[a-zA-Z0-9_-]+)["']/g)) {
    if (match[1]) {
      found.add(match[1]);
    }
  }
  return [...found];
}

function extractSourceTokenReferences(
  cleanedSource: string,
  relPath: string,
  lineStarts: readonly number[],
  ignores: InlineIgnoreMap,
  cssSelfDeclaredInStrings: ReadonlySet<string>,
  astTwVarShorthandHits?: readonly LocatedTokenSpan[],
): TokenReferenceRecord[] {
  const byToken = new Map<string, SourceLocation[]>();
  const seenOffsets = new Set<string>();

  const pushRef = (token: string, startOffset: number, endOffset: number) => {
    if (cssSelfDeclaredInStrings.has(token)) {
      return;
    }
    const loc = spanToLocation(relPath, lineStarts, startOffset, endOffset);
    if (isRuleIgnoredAtLine(ignores, loc.line, "kanon/undefined-token")) {
      return;
    }
    const dedupeKey = `${token}:${startOffset}`;
    if (seenOffsets.has(dedupeKey)) {
      return;
    }
    seenOffsets.add(dedupeKey);
    const list = byToken.get(token) ?? [];
    list.push(loc);
    byToken.set(token, list);
  };

  for (const match of cleanedSource.matchAll(/\bvar\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g)) {
    const token = match[1];
    if (token) {
      const start = match.index ?? 0;
      pushRef(token, start, start + match[0].length);
    }
  }
  if (astTwVarShorthandHits !== undefined) {
    for (const hit of astTwVarShorthandHits) {
      pushRef(hit.token, hit.startOffset, hit.endOffset);
    }
  } else {
    for (const match of cleanedSource.matchAll(TW_V4_VAR_SHORTHAND_REGEX)) {
      const token = match[1];
      if (token) {
        const start = match.index ?? 0;
        pushRef(token, start, start + match[0].length);
      }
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

function pushClassTokensFromString(
  raw: string,
  baseOffset: number,
  lineStarts: readonly number[],
  ignores: InlineIgnoreMap,
  seenKeys: Set<string>,
  out: LocatedMatch[],
): void {
  const tokenRegex = /\S+/g;
  for (const match of raw.matchAll(tokenRegex)) {
    const part = match[0];
    if (part.length === 0 || part.includes("${")) {
      continue;
    }
    const startOffset = baseOffset + (match.index ?? 0);
    const endOffset = startOffset + part.length;
    const dedupeKey = `${startOffset}:${part}`;
    if (seenKeys.has(dedupeKey)) {
      continue;
    }
    seenKeys.add(dedupeKey);
    const startPos = offsetToPosition(lineStarts, startOffset);
    const endPos = offsetToPosition(lineStarts, endOffset);
    out.push({
      value: part,
      line: startPos.line,
      column: startPos.column,
      endLine: endPos.line,
      endColumn: endPos.column,
      ignoredShadowUi: isRuleIgnoredAtLine(ignores, startPos.line, "kanon/shadow-ui"),
      ignoredUndefinedUtility: isRuleIgnoredAtLine(
        ignores,
        startPos.line,
        "kanon/undefined-utility",
      ),
    });
  }
}

function extractClassTokensFromMarkup(
  markup: string,
  baseOffset: number,
  lineStarts: readonly number[],
  ignores: InlineIgnoreMap,
  seenKeys: Set<string>,
): LocatedMatch[] {
  const tokens: LocatedMatch[] = [];
  const attrRegex = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/g;
  for (const match of markup.matchAll(attrRegex)) {
    const raw = match[1] ?? match[2] ?? match[3] ?? "";
    const fullMatch = match[0];
    const valueIdx = fullMatch.indexOf(raw);
    const contentOffset = baseOffset + (match.index ?? 0) + Math.max(0, valueIdx);
    pushClassTokensFromString(raw, contentOffset, lineStarts, ignores, seenKeys, tokens);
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

function getObjectPropertyKeyName(prop: Record<string, unknown>): string | undefined {
  if (prop["type"] !== "Property" || prop["computed"] === true) {
    return undefined;
  }
  const key = prop["key"] as { type?: string; name?: string; value?: unknown } | undefined;
  if (key?.type === "Identifier" && typeof key.name === "string") {
    return key.name;
  }
  if (key?.type === "Literal" && typeof key.value === "string") {
    return key.value;
  }
  return undefined;
}

/**
 * Extracts only actual class-list nodes from `cva(...)` / `tv(...)` configuration objects,
 * deliberately skipping `defaultVariants` and `compoundVariants` variant-matcher keys so
 * variant names like `"text-only"` or `"bg-subtle"` never become false-positive utilities.
 */
function collectClassTokensFromVariantConfig(
  configNode: unknown,
  isTv: boolean,
  lineStarts: readonly number[],
  ignores: InlineIgnoreMap,
  seenKeys: Set<string>,
  out: LocatedMatch[],
): void {
  const obj = unwrapTsExpression(configNode);
  if (!obj || obj["type"] !== "ObjectExpression" || !Array.isArray(obj["properties"])) {
    return;
  }

  for (const rawProp of obj["properties"] as Array<Record<string, unknown>>) {
    const propName = getObjectPropertyKeyName(rawProp);
    const val = unwrapTsExpression(rawProp["value"]);
    if (!propName || !val) {
      continue;
    }

    if (isTv && (propName === "base" || propName === "slots")) {
      collectClassTokensFromAstNode(val, lineStarts, ignores, seenKeys, out, false);
      continue;
    }

    if (
      propName === "variants" &&
      val["type"] === "ObjectExpression" &&
      Array.isArray(val["properties"])
    ) {
      for (const rawGroup of val["properties"] as Array<Record<string, unknown>>) {
        const groupVal = unwrapTsExpression(rawGroup["value"]);
        if (
          !groupVal ||
          groupVal["type"] !== "ObjectExpression" ||
          !Array.isArray(groupVal["properties"])
        ) {
          continue;
        }
        for (const rawOption of groupVal["properties"] as Array<Record<string, unknown>>) {
          collectClassTokensFromAstNode(
            rawOption["value"],
            lineStarts,
            ignores,
            seenKeys,
            out,
            false,
          );
        }
      }
      continue;
    }

    if (
      (propName === "compoundVariants" || (isTv && propName === "compoundSlots")) &&
      val["type"] === "ArrayExpression" &&
      Array.isArray(val["elements"])
    ) {
      for (const rawEl of val["elements"]) {
        const el = unwrapTsExpression(rawEl);
        if (!el || el["type"] !== "ObjectExpression" || !Array.isArray(el["properties"])) {
          continue;
        }
        for (const entryProp of el["properties"] as Array<Record<string, unknown>>) {
          const entryKey = getObjectPropertyKeyName(entryProp);
          if (entryKey === "class" || entryKey === "className") {
            collectClassTokensFromAstNode(
              entryProp["value"],
              lineStarts,
              ignores,
              seenKeys,
              out,
              false,
            );
          }
        }
      }
    }
  }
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

  if (type === "Literal" && typeof ast["value"] === "string") {
    pushClassTokensFromString(ast["value"], start + 1, lineStarts, ignores, seenKeys, out);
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
          // Every oxc-parser TemplateElement starts with its opening `` ` `` or `}` delimiter
          pushClassTokensFromString(
            quasi.value.raw,
            (quasi.start ?? start) + 1,
            lineStarts,
            ignores,
            seenKeys,
            out,
          );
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
          pushClassTokensFromString(
            key.value,
            (key.start ?? start) + 1,
            lineStarts,
            ignores,
            seenKeys,
            out,
          );
        } else if (
          key?.type === "Identifier" &&
          typeof key.name === "string" &&
          !prop["computed"]
        ) {
          pushClassTokensFromString(
            key.name,
            key.start ?? start,
            lineStarts,
            ignores,
            seenKeys,
            out,
          );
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
    } else if (calleeName === "cva") {
      if (args[0]) {
        collectClassTokensFromAstNode(args[0], lineStarts, ignores, seenKeys, out, false);
      }
      if (args[1]) {
        collectClassTokensFromVariantConfig(args[1], false, lineStarts, ignores, seenKeys, out);
      }
    } else if (calleeName === "tv") {
      if (args[0]) {
        collectClassTokensFromVariantConfig(args[0], true, lineStarts, ignores, seenKeys, out);
      }
    }
  }
}

function unwrapReactComponentFn(node: unknown): Record<string, unknown> | undefined {
  if (!node || typeof node !== "object") {
    return undefined;
  }
  const ast = node as Record<string, unknown>;
  const type = ast["type"];
  if (
    type === "FunctionDeclaration" ||
    type === "FunctionExpression" ||
    type === "ArrowFunctionExpression"
  ) {
    return ast;
  }
  if (
    type === "TSAsExpression" ||
    type === "TSSatisfiesExpression" ||
    type === "TSNonNullExpression" ||
    type === "ParenthesizedExpression"
  ) {
    return unwrapReactComponentFn(ast["expression"]);
  }
  if (type === "CallExpression") {
    const calleeName = getCalleeName(ast["callee"]);
    const args = ast["arguments"];
    if (calleeName && REACT_COMPONENT_WRAPPERS.has(calleeName) && Array.isArray(args) && args[0]) {
      return unwrapReactComponentFn(args[0]);
    }
  }
  return undefined;
}

function countUseStatesInFunctionBody(
  bodyNode: unknown,
  lineStarts: readonly number[],
): { count: number; firstLine: number | undefined; firstColumn: number | undefined } {
  let count = 0;
  let firstLine: number | undefined;
  let firstColumn: number | undefined;

  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item);
      }
      return;
    }
    const ast = node as Record<string, unknown>;
    const type = ast["type"];
    // Do not attribute `useState` calls inside nested function/component declarations to the outer component
    if (
      type === "FunctionDeclaration" ||
      type === "FunctionExpression" ||
      type === "ArrowFunctionExpression"
    ) {
      return;
    }
    if (type === "CallExpression" && getCalleeName(ast["callee"]) === "useState") {
      count += 1;
      if (firstLine === undefined && typeof ast["start"] === "number") {
        const pos = offsetToPosition(lineStarts, ast["start"]);
        firstLine = pos.line;
        firstColumn = pos.column;
      }
    }
    for (const [key, val] of Object.entries(ast)) {
      if (key === "type" || key === "start" || key === "end" || key === "loc") {
        continue;
      }
      if (val && typeof val === "object") {
        walk(val);
      }
    }
  };

  walk(bodyNode);
  return { count, firstLine, firstColumn };
}

function isPascalCaseName(name: string | undefined): boolean {
  return typeof name === "string" && /^[A-Z]/.test(name);
}

/**
 * Counts the maximum `useState` hook count within any single React component function in a UI file.
 * Ignores non-UI `.ts`/`.js` files and `use*` custom hooks so `kanon/state-soup` strictly reflects
 * per-component state sprawl rather than summing across multiple small components in one file.
 */
function measurePerComponentUseState(
  program: unknown,
  lineStarts: readonly number[],
  ignores: InlineIgnoreMap,
): { maxCount: number; firstLine?: number; firstColumn?: number; ignored: boolean } {
  const prog = program as { body?: Array<Record<string, unknown>> };
  if (!Array.isArray(prog.body)) {
    return { maxCount: 0, ignored: false };
  }

  const components: Array<{ declLine: number; fn: Record<string, unknown> }> = [];

  const inspectStatement = (stmt: Record<string, unknown>, isDefaultExport: boolean): void => {
    const type = stmt["type"];
    const start = typeof stmt["start"] === "number" ? stmt["start"] : 0;
    const declLine = offsetToLine(lineStarts, start);

    if (type === "ExportNamedDeclaration" && stmt["declaration"]) {
      inspectStatement(stmt["declaration"] as Record<string, unknown>, false);
      return;
    }
    if (type === "ExportDefaultDeclaration" && stmt["declaration"]) {
      const decl = stmt["declaration"] as Record<string, unknown>;
      const fn = unwrapReactComponentFn(decl);
      if (fn) {
        const idName = (fn["id"] as { name?: string } | null | undefined)?.name;
        if (!idName || isPascalCaseName(idName)) {
          components.push({ declLine, fn });
        }
      }
      return;
    }
    if (type === "FunctionDeclaration") {
      const idName = (stmt["id"] as { name?: string } | null | undefined)?.name;
      if (isPascalCaseName(idName) || (isDefaultExport && !idName)) {
        components.push({ declLine, fn: stmt });
      }
      return;
    }
    if (type === "VariableDeclaration" && Array.isArray(stmt["declarations"])) {
      for (const rawDecl of stmt["declarations"] as Array<Record<string, unknown>>) {
        const id = rawDecl["id"] as { type?: string; name?: string } | undefined;
        if (id?.type !== "Identifier" || !isPascalCaseName(id.name)) {
          continue;
        }
        const fn = unwrapReactComponentFn(rawDecl["init"]);
        if (fn) {
          components.push({ declLine, fn });
        }
      }
    }
  };

  for (const stmt of prog.body) {
    inspectStatement(stmt, false);
  }

  let activeBestCount = 0;
  let activeBestFirstLine: number | undefined;
  let activeBestFirstColumn: number | undefined;
  let ignoredBestCount = 0;
  let ignoredBestFirstLine: number | undefined;
  let ignoredBestFirstColumn: number | undefined;

  for (const comp of components) {
    const { count, firstLine, firstColumn } = countUseStatesInFunctionBody(
      comp.fn["body"],
      lineStarts,
    );
    if (count === 0) {
      continue;
    }
    const isIgnored =
      isRuleIgnoredAtLine(ignores, comp.declLine, "kanon/state-soup") ||
      (firstLine !== undefined && isRuleIgnoredAtLine(ignores, firstLine, "kanon/state-soup"));
    if (isIgnored) {
      if (count > ignoredBestCount) {
        ignoredBestCount = count;
        ignoredBestFirstLine = firstLine;
        ignoredBestFirstColumn = firstColumn;
      }
    } else if (count > activeBestCount) {
      activeBestCount = count;
      activeBestFirstLine = firstLine;
      activeBestFirstColumn = firstColumn;
    }
  }

  if (activeBestCount > 0) {
    return {
      maxCount: activeBestCount,
      ...(activeBestFirstLine !== undefined ? { firstLine: activeBestFirstLine } : {}),
      ...(activeBestFirstColumn !== undefined ? { firstColumn: activeBestFirstColumn } : {}),
      ignored: false,
    };
  }

  return {
    maxCount: ignoredBestCount,
    ...(ignoredBestFirstLine !== undefined ? { firstLine: ignoredBestFirstLine } : {}),
    ...(ignoredBestFirstColumn !== undefined ? { firstColumn: ignoredBestFirstColumn } : {}),
    ignored: ignoredBestCount > 0,
  };
}

function isGodViewIgnoredInHeader(source: string, ignores: InlineIgnoreMap): boolean {
  const lines = source.split(/\r?\n/);
  const maxHeaderLines = Math.min(lines.length, 20);
  for (let i = 0; i < maxHeaderLines; i += 1) {
    const lineNum = i + 1;
    if (isRuleIgnoredAtLine(ignores, lineNum, "kanon/god-view")) {
      return true;
    }
    const trimmed = (lines[i] ?? "").trim();
    if (
      trimmed.length === 0 ||
      trimmed.startsWith("//") ||
      trimmed.startsWith("/*") ||
      trimmed.startsWith("*") ||
      trimmed.startsWith("*/") ||
      /^["']use (?:client|server)["'];?$/.test(trimmed)
    ) {
      continue;
    }
    // Reached the first non-directive statement; also check suppression targeting that line
    return isRuleIgnoredAtLine(ignores, lineNum, "kanon/god-view");
  }
  return false;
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

function collectRuntimeImportNames(
  entries: ReadonlyArray<{ importName: { name?: string | null }; isType?: boolean }>,
): { names: string[]; allTypeOnly: boolean } {
  const names: string[] = [];
  let hasRuntimeEntry = false;
  for (const entry of entries) {
    if (entry.isType) {
      continue;
    }
    hasRuntimeEntry = true;
    if (entry.importName.name) {
      names.push(entry.importName.name);
    }
  }
  return {
    names,
    allTypeOnly: entries.length > 0 && !hasRuntimeEntry,
  };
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
      if (entry.isType) {
        continue;
      }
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

function mergeInlineIgnores(
  a: ParsedInlineIgnores,
  b: ParsedInlineIgnores,
  lineOffsetB: number,
): ParsedInlineIgnores {
  const ignores = new Map<number, Set<string>>();
  for (const [line, rules] of a.ignores) {
    ignores.set(line, new Set(rules));
  }
  for (const [line, rules] of b.ignores) {
    const shifted = line + lineOffsetB;
    const existing = ignores.get(shifted) ?? new Set<string>();
    for (const rule of rules) {
      existing.add(rule);
    }
    ignores.set(shifted, existing);
  }
  const invalid = [
    ...a.invalid,
    ...b.invalid.map((inv) => ({
      ...inv,
      line: inv.line + lineOffsetB,
    })),
  ];
  return { ignores, invalid };
}

/**
 * Scans a business source file (.ts/.tsx/.js/.jsx/.astro) with oxc-parser,
 * UTF-16 accurate AST line/column mapping, AST-based class extraction, barrel/alias UI import
 * resolution (excluding type-only imports), per-component `useState` measurement,
 * and comment-only reasoned inline ignores.
 */
export function scanSourceFile(absPath: string, ctx: UiImportContext): FileScanContribution {
  const source = readFileSync(absPath, "utf8");
  const lineStarts = buildLineIndex(source);
  const relPath = normalizeRelPath(ctx.rootDir, absPath);
  const lines = source.length === 0 ? 0 : lineStarts.length;
  const isAstro = absPath.endsWith(".astro");
  const isJsxUiFile = /\.(?:tsx|jsx)$/.test(absPath);

  const uiImports = new Set<string>();
  const rawInteractiveTags: Record<string, number> = {};
  const rawInteractiveTagLines: Record<string, number[]> = {};
  const rawInteractiveTagLocations: Record<string, RawTagOccurrence[]> = {};
  let useStateCount = 0;
  let firstUseStateLine: number | undefined;
  let firstUseStateColumn: number | undefined;
  let ignoredStateSoup = false;
  let inlineStyleCount = 0;
  const classTokens: LocatedMatch[] = [];
  const seenClassKeys = new Set<string>();
  const extraDefinedInlineTokens = new Set<string>();
  const fileDefinedTokens = new Set<string>();
  const cssSelfDeclaredInStrings = new Set<string>();
  let astTwVarShorthandHits: LocatedTokenSpan[] | undefined;
  let parsedIgnores: ParsedInlineIgnores = { ignores: new Map(), invalid: [] };
  let cleanedForArb: string;

  const recordRawTag = (tag: string, startOffset: number, endOffset: number, hint?: RawTagHint) => {
    if (!RAW_INTERACTIVE_TAGS.has(tag)) {
      return;
    }
    const loc = spanToLocation(relPath, lineStarts, startOffset, endOffset);
    if (isRuleIgnoredAtLine(parsedIgnores.ignores, loc.line, "kanon/shadow-ui")) {
      return;
    }
    rawInteractiveTags[tag] = (rawInteractiveTags[tag] ?? 0) + 1;
    const list = rawInteractiveTagLines[tag] ?? [];
    list.push(loc.line);
    rawInteractiveTagLines[tag] = list;

    const occList = rawInteractiveTagLocations[tag] ?? [];
    occList.push({
      ...loc,
      ...(hint ? { hint } : {}),
    });
    rawInteractiveTagLocations[tag] = occList;
  };

  if (isAstro) {
    const { frontmatter, template, templateOffset } = splitAstroFile(source);
    let cleanedFrontmatter = source.slice(0, templateOffset);
    let frontmatterIgnores: ParsedInlineIgnores = { ignores: new Map(), invalid: [] };
    if (frontmatter.trim().length > 0) {
      const parsed = parseSync(`${absPath}.ts`, frontmatter);
      for (const imp of parsed.module.staticImports) {
        const { names, allTypeOnly } = collectRuntimeImportNames(imp.entries);
        if (allTypeOnly) {
          continue;
        }
        for (const prim of resolveUiPrimitivesFromImport(
          imp.moduleRequest.value,
          names,
          absPath,
          ctx,
        )) {
          uiImports.add(prim);
        }
      }
      recordReExportedUiPrimitives(parsed, absPath, ctx, uiImports);
      const fmOffset = source.indexOf(frontmatter);
      const shiftedComments = parsed.comments.map((c) => ({
        value: c.value,
        start: fmOffset + c.start,
        end: fmOffset + c.end,
      }));
      frontmatterIgnores = parseInlineIgnoresFromComments(lineStarts, shiftedComments);
      cleanedFrontmatter = maskSpansPreservingLines(cleanedFrontmatter, shiftedComments);
    }
    const templateLineOffset = offsetToLine(lineStarts, templateOffset) - 1;
    const templateIgnores = parseInlineIgnoresDetailed(template);
    parsedIgnores = mergeInlineIgnores(frontmatterIgnores, templateIgnores, templateLineOffset);
    const cleanedTemplate = stripHtmlCommentsPreservingLines(
      stripCommentsPreservingLines(template, false),
    );
    for (const match of cleanedTemplate.matchAll(
      /<(button|input|select|textarea|table)\b([^>]*)>/g,
    )) {
      const tag = match[1];
      const attrText = match[2] ?? "";
      if (!tag) {
        continue;
      }
      if (tag === "input") {
        const typeMatch = /\btype\s*=\s*["']([^"']+)["']/i.exec(attrText);
        if (typeMatch?.[1] && SKIPPED_INPUT_TYPES.has(typeMatch[1].toLowerCase())) {
          continue;
        }
      }
      const startOffset = templateOffset + (match.index ?? 0);
      recordRawTag(tag, startOffset, startOffset + match[0].length);
    }
    inlineStyleCount = [...cleanedTemplate.matchAll(/\bstyle\s*=\s*["'{]/g)].length;
    classTokens.push(
      ...extractClassTokensFromMarkup(
        cleanedTemplate,
        templateOffset,
        lineStarts,
        parsedIgnores.ignores,
        seenClassKeys,
      ),
    );
    cleanedForArb = `${cleanedFrontmatter}${cleanedTemplate}`;
  } else {
    const parsed = parseSync(absPath, source);
    parsedIgnores = parseInlineIgnoresFromComments(lineStarts, parsed.comments);
    astTwVarShorthandHits = [];
    const chartContainerNames = new Set<string>(["ChartContainer"]);
    const chartConfigTypeNames = new Set<string>(["ChartConfig"]);

    for (const imp of parsed.module.staticImports) {
      const spec = imp.moduleRequest.value;
      const { names, allTypeOnly } = collectRuntimeImportNames(imp.entries);

      if (/^geist\/font(?:\/|$)/.test(spec)) {
        for (const entry of imp.entries) {
          if (entry.importName.name === "GeistSans") {
            extraDefinedInlineTokens.add("--font-geist-sans");
          } else if (entry.importName.name === "GeistMono") {
            extraDefinedInlineTokens.add("--font-geist-mono");
          }
        }
      }

      if (/(?:^|\/)chart(?:\.[tj]sx?)?$/.test(spec) || names.includes("ChartContainer")) {
        for (const entry of imp.entries) {
          if (entry.importName.name === "ChartContainer" && entry.localName.value) {
            chartContainerNames.add(entry.localName.value);
          }
          if (entry.importName.name === "ChartConfig" && entry.localName.value) {
            chartConfigTypeNames.add(entry.localName.value);
          }
        }
      }

      if (allTypeOnly) {
        continue;
      }
      for (const prim of resolveUiPrimitivesFromImport(spec, names, absPath, ctx)) {
        uiImports.add(prim);
      }
    }
    recordReExportedUiPrimitives(parsed, absPath, ctx, uiImports);

    if (isJsxUiFile) {
      const stateStats = measurePerComponentUseState(
        parsed.program,
        lineStarts,
        parsedIgnores.ignores,
      );
      useStateCount = stateStats.maxCount;
      firstUseStateLine = stateStats.firstLine;
      firstUseStateColumn = stateStats.firstColumn;
      ignoredStateSoup = stateStats.ignored;
    }

    const localObjectKeys = new Map<string, string[]>();
    const pendingChartConfigIds = new Set<string>();
    const twHits = astTwVarShorthandHits;

    const registerChartKeys = (keys: readonly string[]) => {
      for (const k of keys) {
        if (/^[a-zA-Z0-9_-]+$/.test(k)) {
          fileDefinedTokens.add(`--color-${k}`);
        }
      }
    };

    const visitor = new Visitor({
      VariableDeclarator(node) {
        const id = node.id as unknown as Record<string, unknown>;
        const init = node.init as unknown as Record<string, unknown> | null;
        if (!init) {
          return;
        }
        const objKeys = extractObjectLiteralKeys(init);
        if (id["type"] === "Identifier" && typeof id["name"] === "string" && objKeys.length > 0) {
          localObjectKeys.set(id["name"], objKeys);
        }

        const hasChartAnnotation = [...chartConfigTypeNames].some((name) =>
          typeAnnotationReferencesName(id["typeAnnotation"], name),
        );
        const hasChartSatisfies =
          (init["type"] === "TSSatisfiesExpression" || init["type"] === "TSAsExpression") &&
          [...chartConfigTypeNames].some((name) =>
            typeAnnotationReferencesName(init["typeAnnotation"], name),
          );
        if (hasChartAnnotation || hasChartSatisfies) {
          registerChartKeys(objKeys);
        }
      },
      TemplateLiteral(node) {
        const rawText = node.quasis.map((q) => q.value.raw).join(" ");
        if (rawText.includes("--") && rawText.includes(":")) {
          collectCssSelfDeclarationsFromText(rawText, cssSelfDeclaredInStrings);
        }
        for (const q of node.quasis) {
          collectTwVarShorthandInSlice(q.value.raw, q.start + 1, twHits);
        }
      },
      Literal(node) {
        if (typeof node.value === "string") {
          if (
            node.value.includes("var(") &&
            node.value.includes("--") &&
            node.value.includes(":")
          ) {
            collectCssSelfDeclarationsFromText(node.value, cssSelfDeclaredInStrings);
          }
          const rawSlice = source.slice(node.start + 1, Math.max(node.start + 1, node.end - 1));
          collectTwVarShorthandInSlice(rawSlice, node.start + 1, twHits);
        }
      },
      CallExpression(node) {
        const calleeName = getCalleeName(node.callee);
        if (
          calleeName &&
          (CLASS_HELPER_NAMES.has(calleeName) || VARIANT_HELPER_NAMES.has(calleeName))
        ) {
          collectClassTokensFromAstNode(
            node,
            lineStarts,
            parsedIgnores.ignores,
            seenClassKeys,
            classTokens,
            CLASS_HELPER_NAMES.has(calleeName),
          );
        }
      },
      JSXOpeningElement(node) {
        const rawAttrs = node.attributes as unknown as Array<Record<string, unknown>>;
        if (node.name.type === "JSXIdentifier") {
          const tagName = node.name.name;
          if (RAW_INTERACTIVE_TAGS.has(tagName)) {
            if (tagName === "input" && shouldSkipRawInput(rawAttrs)) {
              // Intentional non-stylable native input (hidden/file/color/range or dropzone spread)
            } else {
              const hint = tagName === "button" ? inferButtonHint(rawAttrs) : undefined;
              recordRawTag(tagName, node.start, node.end, hint);
            }
          }

          if (chartContainerNames.has(tagName)) {
            for (const attr of rawAttrs) {
              if (attr["type"] !== "JSXAttribute") {
                continue;
              }
              const attrName = attr["name"] as { type?: string; name?: string } | undefined;
              if (attrName?.type !== "JSXIdentifier" || attrName.name !== "config") {
                continue;
              }
              const val = attr["value"] as Record<string, unknown> | null | undefined;
              if (val?.["type"] === "JSXExpressionContainer") {
                const expr = unwrapTsExpression(val["expression"]);
                if (expr?.["type"] === "ObjectExpression") {
                  registerChartKeys(extractObjectLiteralKeys(expr));
                } else if (expr?.["type"] === "Identifier" && typeof expr["name"] === "string") {
                  pendingChartConfigIds.add(expr["name"]);
                }
              }
            }
          }
        }
        for (const attr of node.attributes) {
          if (attr.type !== "JSXAttribute" || attr.name.type !== "JSXIdentifier") {
            continue;
          }
          if (attr.name.name === "style") {
            inlineStyleCount += 1;
          } else if (attr.name.name === "className" || attr.name.name === "class") {
            // Avoid redundant traversal when the expression is a direct cn()/cva()/tv() call
            // already visited by the CallExpression visitor above.
            const rawVal = attr.value as unknown as Record<string, unknown> | null;
            const innerExpr =
              rawVal?.["type"] === "JSXExpressionContainer"
                ? unwrapTsExpression(rawVal["expression"])
                : undefined;
            const directCallee =
              innerExpr?.["type"] === "CallExpression"
                ? getCalleeName(innerExpr["callee"])
                : undefined;
            if (
              directCallee &&
              (CLASS_HELPER_NAMES.has(directCallee) || VARIANT_HELPER_NAMES.has(directCallee))
            ) {
              continue;
            }
            collectClassTokensFromAstNode(
              attr.value,
              lineStarts,
              parsedIgnores.ignores,
              seenClassKeys,
              classTokens,
              true,
            );
          }
        }
      },
    });
    visitor.visit(parsed.program);

    for (const cfgId of pendingChartConfigIds) {
      const keys = localObjectKeys.get(cfgId);
      if (keys) {
        registerChartKeys(keys);
      }
    }

    // Use oxc-parser's exact comment spans so JSX apostrophes and JS regex literals never break masking
    cleanedForArb = maskSpansPreservingLines(source, parsed.comments);
  }

  const { ignores, invalid } = parsedIgnores;

  const arbitraryValues: LocatedMatch[] = [];
  for (const match of cleanedForArb.matchAll(ARBITRARY_TW_REGEX)) {
    const startOffset = match.index ?? 0;
    const endOffset = startOffset + match[0].length;
    const startPos = offsetToPosition(lineStarts, startOffset);
    if (isRuleIgnoredAtLine(ignores, startPos.line, "kanon/repeated-arbitrary-value")) {
      continue;
    }
    const endPos = offsetToPosition(lineStarts, endOffset);
    arbitraryValues.push({
      value: match[0],
      line: startPos.line,
      column: startPos.column,
      endLine: endPos.line,
      endColumn: endPos.column,
    });
  }

  const invalidIgnores: InvalidIgnoreRecord[] = invalid.map((inv) => ({
    file: relPath,
    line: inv.line,
    column: inv.column,
    endLine: inv.line,
    endColumn: inv.endColumn,
    directive: inv.directive,
    reason: inv.reason,
  }));

  const rawTokenRefs = extractSourceTokenReferences(
    cleanedForArb,
    relPath,
    lineStarts,
    ignores,
    cssSelfDeclaredInStrings,
    astTwVarShorthandHits,
  );
  const tokenReferences =
    fileDefinedTokens.size > 0
      ? rawTokenRefs.filter((ref) => !fileDefinedTokens.has(ref.token))
      : rawTokenRefs;

  const definedInlineTokens = [
    ...new Set([...extractInlineTokenAssignments(cleanedForArb), ...extraDefinedInlineTokens]),
  ];

  return {
    record: {
      file: relPath,
      lines,
      uiImports: [...uiImports].toSorted(),
      rawInteractiveTags,
      rawInteractiveTagLines,
      ...(Object.keys(rawInteractiveTagLocations).length > 0 ? { rawInteractiveTagLocations } : {}),
      useStateCount,
      ...(firstUseStateLine !== undefined ? { firstUseStateLine } : {}),
      ...(firstUseStateColumn !== undefined ? { firstUseStateColumn } : {}),
      inlineStyleCount,
    },
    arbitraryValues,
    classTokens,
    tokenReferences,
    definedInlineTokens,
    invalidIgnores,
    ignoredGodView: isGodViewIgnoredInHeader(source, ignores),
    ignoredStateSoup,
  };
}
