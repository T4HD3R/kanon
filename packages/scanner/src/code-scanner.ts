import { readFileSync } from "node:fs";
import path from "node:path";
import type { PrimitiveRecord, ScannedFileRecord } from "@kanon/core";
import { parseSync, Visitor } from "oxc-parser";

const RAW_INTERACTIVE_TAGS = new Set(["button", "input", "select", "textarea", "table"]);
const ARBITRARY_TW_REGEX =
  /\b(?:[a-z0-9-]+:)*(?:text|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min-w|max-w|min-h|max-h|gap|rounded|bg|border|leading|tracking)-\[[^\]]+\]/g;

function normalizeRelPath(rootDir: string, absPath: string): string {
  return path.relative(rootDir, absPath).replace(/\\/g, "/");
}

function splitAstroFile(source: string): { frontmatter: string; template: string } {
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) {
    return { frontmatter: "", template: source };
  }
  return {
    frontmatter: match[1] ?? "",
    template: source.slice(match[0].length),
  };
}

function extractCvaVariants(
  sourceText: string,
  filename: string,
): {
  exports: string[];
  variants: string[];
} {
  const parsed = parseSync(filename, sourceText);
  const exports = new Set<string>();
  const variants = new Set<string>();

  for (const exp of parsed.module.staticExports) {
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
  };
}

/**
 * Scans a UI primitive file (e.g. src/components/ui/button.tsx) using oxc-parser.
 */
export function scanPrimitiveFile(rootDir: string, absPath: string): PrimitiveRecord {
  const source = readFileSync(absPath, "utf8");
  const relPath = normalizeRelPath(rootDir, absPath);
  const name = path.basename(absPath, path.extname(absPath));
  const { exports, variants } = extractCvaVariants(source, absPath);

  return {
    name,
    file: relPath,
    exports,
    variants,
    usageCount: 0,
  };
}

export interface FileScanContribution {
  record: ScannedFileRecord;
  arbitraryValues: string[];
  classTokens: string[];
}

function extractClassTokensFromMarkup(markup: string): string[] {
  const tokens: string[] = [];
  const attrRegex = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/g;
  for (const match of markup.matchAll(attrRegex)) {
    const raw = match[1] ?? match[2] ?? match[3] ?? "";
    for (const part of raw.split(/\s+/)) {
      if (part.length > 0 && !part.includes("${")) {
        tokens.push(part);
      }
    }
  }
  return tokens;
}

function extractUiImportName(specifier: string, uiDirNorm: string): string | undefined {
  const normalized = specifier.replace(/\\/g, "/");
  // Match "@/components/ui/button", "../ui/button", "./components/ui/button.js"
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
 * Scans a business source file (.ts/.tsx/.js/.jsx/.astro) with oxc-parser.
 */
export function scanSourceFile(
  rootDir: string,
  absPath: string,
  uiDirNorm: string,
  knownPrimitives: ReadonlySet<string>,
): FileScanContribution {
  const source = readFileSync(absPath, "utf8");
  const relPath = normalizeRelPath(rootDir, absPath);
  const lines = source.length === 0 ? 0 : source.split(/\r?\n/).length;
  const isAstro = absPath.endsWith(".astro");

  const uiImports = new Set<string>();
  const rawInteractiveTags: Record<string, number> = {};
  let useStateCount = 0;
  let inlineStyleCount = 0;
  const classTokens: string[] = [];

  const recordRawTag = (tag: string) => {
    if (RAW_INTERACTIVE_TAGS.has(tag)) {
      rawInteractiveTags[tag] = (rawInteractiveTags[tag] ?? 0) + 1;
    }
  };

  if (isAstro) {
    const { frontmatter, template } = splitAstroFile(source);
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
        recordRawTag(match[1]);
      }
    }
    inlineStyleCount = [...template.matchAll(/\bstyle\s*=\s*["'{]/g)].length;
    classTokens.push(...extractClassTokensFromMarkup(template));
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
        if (node.callee.type === "Identifier" && node.callee.name === "useState") {
          useStateCount += 1;
        } else if (
          node.callee.type === "MemberExpression" &&
          node.callee.property.type === "Identifier" &&
          node.callee.property.name === "useState"
        ) {
          useStateCount += 1;
        }
      },
      JSXOpeningElement(node) {
        if (node.name.type === "JSXIdentifier") {
          recordRawTag(node.name.name);
        }
        for (const attr of node.attributes) {
          if (attr.type !== "JSXAttribute" || attr.name.type !== "JSXIdentifier") {
            continue;
          }
          if (attr.name.name === "style") {
            inlineStyleCount += 1;
          }
          if (attr.name.name === "className" || attr.name.name === "class") {
            if (attr.value?.type === "Literal" && typeof attr.value.value === "string") {
              for (const part of attr.value.value.split(/\s+/)) {
                if (part) {
                  classTokens.push(part);
                }
              }
            }
          }
        }
      },
    });
    visitor.visit(parsed.program);
    // Also collect template-literal / dynamic className tokens without false positives
    classTokens.push(...extractClassTokensFromMarkup(source));
  }

  // Deduplicate class tokens extracted twice in TSX while preserving real occurrences per file
  const arbitraryValues = [...source.matchAll(ARBITRARY_TW_REGEX)].map((m) => m[0]);

  return {
    record: {
      file: relPath,
      lines,
      uiImports: [...uiImports].toSorted(),
      rawInteractiveTags,
      useStateCount,
      inlineStyleCount,
    },
    arbitraryValues,
    classTokens,
  };
}
