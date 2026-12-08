import type {
  CssTokenRecord,
  Diagnostic,
  DocTokenRecord,
  Inventory,
  KanonConfig,
  PrimitiveRecord,
  TokenReferenceRecord,
  TokenUtilityUsageRecord,
} from "@kanon-ui/core";
import {
  classifyTokenGroup,
  resolvePrimitiveImportPath,
  type TokenSemanticGroup,
} from "./context-renderer.js";

export interface InspectPrimitiveResult {
  kind: "primitive";
  query: string;
  primitive: PrimitiveRecord;
  importPath: string;
  usedInFiles: string[];
  relatedDiagnostics: Diagnostic[];
}

export interface InspectTokenResult {
  kind: "token";
  query: string;
  group: TokenSemanticGroup;
  token: CssTokenRecord;
  docToken?: DocTokenRecord;
  references: TokenReferenceRecord[];
  totalReferences: number;
  utilityUsages?: TokenUtilityUsageRecord;
  totalUtilityUsages: number;
  relatedDiagnostics: Diagnostic[];
}

export interface InspectNotFoundResult {
  kind: "not-found";
  query: string;
  suggestions: string[];
}

export type InspectResult = InspectPrimitiveResult | InspectTokenResult | InspectNotFoundResult;

function getAllInspectableComponents(inventory: Inventory): PrimitiveRecord[] {
  return [...inventory.primitives, ...(inventory.shells ?? []), ...(inventory.composites ?? [])];
}

function buildSuggestions(inventory: Inventory, query: string): string[] {
  const needle = query.trim().toLowerCase().replace(/^--/, "");
  const allComponents = getAllInspectableComponents(inventory);
  if (!needle) {
    return [
      ...allComponents.slice(0, 5).map((p) => p.name),
      ...inventory.cssTokens.slice(0, 5).map((t) => t.name),
    ];
  }

  const scored: Array<{ label: string; score: number }> = [];
  for (const prim of allComponents) {
    const lowerName = prim.name.toLowerCase();
    if (lowerName.includes(needle) || needle.includes(lowerName)) {
      scored.push({ label: prim.name, score: lowerName.startsWith(needle) ? 3 : 2 });
    } else if (prim.exports.some((e) => e.toLowerCase().includes(needle))) {
      scored.push({ label: prim.name, score: 1 });
    }
  }
  for (const tok of inventory.cssTokens) {
    const lowerTok = tok.name.toLowerCase();
    const stripped = lowerTok.slice(2);
    if (lowerTok.includes(needle) || stripped.includes(needle)) {
      scored.push({ label: tok.name, score: stripped.startsWith(needle) ? 3 : 2 });
    }
  }

  return scored
    .toSorted((a, b) => b.score - a.score || a.label.localeCompare(b.label))
    .slice(0, 8)
    .map((item) => item.label);
}

function buildPrimitiveResult(
  inventory: Inventory,
  diagnostics: readonly Diagnostic[],
  query: string,
  primitive: PrimitiveRecord,
  config?: Pick<KanonConfig, "uiDir" | "uiImportAliases">,
): InspectPrimitiveResult {
  const fromFiles = inventory.files
    .filter(
      (f) =>
        f.uiImports.includes(primitive.name) ||
        Boolean(f.shellImports?.includes(primitive.name)) ||
        Boolean(f.compositeImports?.includes(primitive.name)),
    )
    .map((f) => f.file);
  const usedInFiles = [...new Set([...fromFiles, ...(primitive.importers ?? [])])].toSorted();

  const relatedDiagnostics = diagnostics.filter((d) => {
    if (d.file === primitive.file) {
      return true;
    }
    const segments = d.fingerprint.split("::");
    return segments.includes(primitive.name) || segments.includes(`<${primitive.name}>`);
  });

  return {
    kind: "primitive",
    query,
    primitive,
    importPath: primitive.importSpecifier ?? resolvePrimitiveImportPath(primitive.file, config),
    usedInFiles,
    relatedDiagnostics,
  };
}

function buildTokenResult(
  inventory: Inventory,
  diagnostics: readonly Diagnostic[],
  query: string,
  token: CssTokenRecord,
): InspectTokenResult {
  const references = inventory.tokenReferences
    .filter((r) => r.token === token.name)
    .toSorted((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const totalReferences = references.reduce((sum, r) => sum + r.count, 0);
  const utilityUsages = inventory.tokenUtilityUsages?.find((u) => u.token === token.name);
  const totalUtilityUsages = utilityUsages?.count ?? 0;
  const docToken = inventory.docTokens.find((d) => d.name === token.name);
  const relatedDiagnostics = diagnostics.filter((d) => {
    const segments = d.fingerprint.split("::");
    return segments.includes(token.name) || Boolean(d.items?.includes(token.name));
  });

  return {
    kind: "token",
    query,
    group: classifyTokenGroup(token.name),
    token,
    ...(docToken ? { docToken } : {}),
    references,
    totalReferences,
    ...(utilityUsages ? { utilityUsages } : {}),
    totalUtilityUsages,
    relatedDiagnostics,
  };
}

/**
 * Inspects a single UI primitive, Surface AppShell, Composite component (by file stem or exported symbol)
 * or CSS custom property token (with or without leading `--`) on demand.
 */
export function inspectTarget(
  inventory: Inventory,
  diagnostics: readonly Diagnostic[],
  rawQuery: string,
  config?: Pick<KanonConfig, "uiDir" | "uiImportAliases">,
): InspectResult {
  const query = rawQuery.trim();
  const lower = query.toLowerCase();

  if (query.startsWith("--")) {
    const token =
      inventory.cssTokens.find((t) => t.name === query) ??
      inventory.cssTokens.find((t) => t.name.toLowerCase() === lower);
    if (token) {
      return buildTokenResult(inventory, diagnostics, query, token);
    }
    return {
      kind: "not-found",
      query,
      suggestions: buildSuggestions(inventory, query),
    };
  }

  const allComponents = getAllInspectableComponents(inventory);

  const byName =
    allComponents.find((p) => p.name === query) ??
    allComponents.find((p) => p.name.toLowerCase() === lower);
  if (byName) {
    return buildPrimitiveResult(inventory, diagnostics, query, byName, config);
  }

  const byExport =
    allComponents.find((p) => p.exports.includes(query)) ??
    allComponents.find((p) => p.exports.some((e) => e.toLowerCase() === lower));
  if (byExport) {
    return buildPrimitiveResult(inventory, diagnostics, query, byExport, config);
  }

  const tokenPrefixed = `--${query}`;
  const tokenByBareName =
    inventory.cssTokens.find((t) => t.name === tokenPrefixed) ??
    inventory.cssTokens.find((t) => t.name.toLowerCase() === `--${lower}`);
  if (tokenByBareName) {
    return buildTokenResult(inventory, diagnostics, query, tokenByBareName);
  }

  return {
    kind: "not-found",
    query,
    suggestions: buildSuggestions(inventory, query),
  };
}
