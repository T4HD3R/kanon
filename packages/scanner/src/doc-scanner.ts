import { readFileSync } from "node:fs";
import type { DocTokenRecord } from "@kanon/core";

/**
 * Extracts CSS custom property tokens documented in Markdown design specs (e.g. DESIGN.md)
 * along with exact 1-based line numbers so Kanon can detect silent doc-to-code drift.
 */
export function scanDesignDoc(absPath: string, relPath: string): DocTokenRecord[] {
  const text = readFileSync(absPath, "utf8");
  const seen = new Map<string, DocTokenRecord>();
  const lines = text.split(/\r?\n/);

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx] ?? "";
    const lineNumber = lineIdx + 1;
    if (!line.trim().startsWith("|")) {
      continue;
    }
    const cells = line
      .split("|")
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
    if (cells.length < 2) {
      continue;
    }
    const firstCell = cells[0] ?? "";
    const secondCell = cells[1] ?? "";
    // Skip shorthand range rows like `--chart-1 .. --chart-5` where prose describes multiple series
    if (firstCell.includes("..")) {
      continue;
    }
    const tokenMatches = [...firstCell.matchAll(/`(--[a-zA-Z0-9_-]+)`/g)];
    if (tokenMatches.length === 0) {
      continue;
    }
    const valueMatches = [...secondCell.matchAll(/`([^`]+)`/g)].map((m) => m[1]?.trim() ?? "");

    for (let idx = 0; idx < tokenMatches.length; idx += 1) {
      const name = tokenMatches[idx]?.[1];
      if (!name || name.includes("*")) {
        continue;
      }
      const val = valueMatches[idx] ?? (tokenMatches.length === 1 ? valueMatches[0] : undefined);
      // Skip purely descriptive prose or bare angle annotations (e.g. "42deg")
      const isCssLike =
        val !== undefined &&
        !/^\d+(?:\.\d+)?deg$/i.test(val) &&
        /^(oklch|rgb|hsl|#|var\(|--alpha\(|color-mix\(|\d+(?:\.\d+)?(?:px|rem|em|%|ms|s)$)/i.test(
          val,
        );
      if (!seen.has(name)) {
        seen.set(name, {
          name,
          file: relPath,
          line: lineNumber,
          ...(isCssLike ? { lightValue: val.replace(/\s+/g, " ") } : {}),
        });
      }
    }
  }

  return [...seen.values()].toSorted((a, b) => a.line - b.line || a.name.localeCompare(b.name));
}
