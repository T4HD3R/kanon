import { readFileSync } from "node:fs";
import type { DocTokenRecord } from "@kanon-ui/core";

export interface TableColumnMap {
  tokenCol: number;
  lightCol?: number;
  darkCol?: number;
}

/**
 * Determines whether a backticked cell value looks like a concrete CSS custom property value
 * (color, length, calc/clamp, shadow, font-weight/channel triplet, etc.) rather than prose.
 */
export function isCssLikeValue(val: string | undefined): val is string {
  if (val === undefined) {
    return false;
  }
  const trimmed = val.trim();
  if (trimmed.length === 0 || trimmed === "-" || /^\d+(?:\.\d+)?deg$/i.test(trimmed)) {
    return false;
  }
  if (
    /^(?:oklch|oklab|lab|lch|rgb|rgba|hsl|hsla|hwb|color|color-mix|light-dark|var|--alpha|calc|clamp|min|max|cubic-bezier|linear-gradient|radial-gradient)\(/i.test(
      trimmed,
    )
  ) {
    return true;
  }
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) {
    return true;
  }
  // Single or multi-part CSS lengths/durations/shadows (e.g. `0.5rem`, `0 1px 2px rgb(...)`, `100dvh`)
  if (
    /^-?\d+(?:\.\d+)?(?:px|rem|em|%|ms|s|vw|vh|dvh|svh|lvh|ch|fr)(?:\s+.+)?$/i.test(trimmed) ||
    /^0(?:\s+-?\d+(?:\.\d+)?(?:px|rem|em|%))+(?:\s+.+)?$/i.test(trimmed)
  ) {
    return true;
  }
  // Bare HSL/RGB/OKLCH channel triplets used in shadcn v3/v4 token tables (e.g. `222.2 84% 4.9%`)
  if (/^\d+(?:\.\d+)?\s+\d+(?:\.\d+)?%\s+\d+(?:\.\d+)?%(?:\s*\/\s*[\d.%]+)?$/.test(trimmed)) {
    return true;
  }
  return false;
}

export function isMarkdownTableSeparator(cells: readonly string[]): boolean {
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function detectTableColumnMap(headerCells: readonly string[]): TableColumnMap | undefined {
  let tokenCol = -1;
  let lightCol = -1;
  let darkCol: number | undefined;

  for (let i = 0; i < headerCells.length; i += 1) {
    const lower = (headerCells[i] ?? "").toLowerCase();
    if (tokenCol === -1 && /\b(?:token|variable|property|css\s*var|name)\b/.test(lower)) {
      tokenCol = i;
    } else if (
      lightCol === -1 &&
      /\b(?:light|default|value)\b/.test(lower) &&
      !/\bdark\b/.test(lower)
    ) {
      lightCol = i;
    } else if (darkCol === undefined && /\bdark\b/.test(lower)) {
      darkCol = i;
    }
  }

  if (tokenCol === -1 && lightCol === -1) {
    return undefined;
  }

  const resolvedToken = tokenCol === -1 ? 0 : tokenCol;
  const fallbackLight = resolvedToken === 0 ? 1 : resolvedToken + 1;
  const resolvedLight =
    lightCol !== -1 ? lightCol : darkCol === fallbackLight ? undefined : fallbackLight;
  return {
    tokenCol: resolvedToken,
    ...(resolvedLight !== undefined ? { lightCol: resolvedLight } : {}),
    ...(darkCol !== undefined ? { darkCol } : {}),
  };
}

/**
 * Extracts CSS custom property tokens documented in Markdown design specs (e.g. DESIGN.md)
 * along with exact 1-based line numbers so Kanon can detect silent light and dark doc-to-code drift.
 * Ignores Markdown fenced code blocks (` ``` ` / `~~~`) and supports flexible column layouts.
 */
export function scanDesignDoc(
  absPath: string,
  relPath: string,
  preloadedText?: string,
): DocTokenRecord[] {
  const text = preloadedText ?? readFileSync(absPath, "utf8");
  const seen = new Map<string, DocTokenRecord>();
  const lines = text.split(/\r?\n/);

  let activeFence: { char: "`" | "~"; len: number } | undefined;
  let currentCols: TableColumnMap = { tokenCol: 0, lightCol: 1 };
  let prevTableHeaderCells: string[] | undefined;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx] ?? "";
    const lineNumber = lineIdx + 1;
    const trimmed = line.trim();

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "";
      const char = marker[0] as "`" | "~";
      if (!activeFence) {
        activeFence = { char, len: marker.length };
      } else if (
        activeFence.char === char &&
        marker.length >= activeFence.len &&
        trimmed.slice(marker.length).trim() === ""
      ) {
        activeFence = undefined;
      }
      prevTableHeaderCells = undefined;
      continue;
    }

    if (activeFence) {
      continue;
    }

    if (!trimmed.startsWith("|")) {
      currentCols = { tokenCol: 0, lightCol: 1 };
      prevTableHeaderCells = undefined;
      continue;
    }

    const cells = trimmed
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());

    if (cells.length < 2) {
      continue;
    }

    if (isMarkdownTableSeparator(cells)) {
      if (prevTableHeaderCells) {
        const detected = detectTableColumnMap(prevTableHeaderCells);
        if (detected) {
          currentCols = detected;
        }
      }
      continue;
    }

    // Track potential header row (rows without `--token` code spans)
    if (!trimmed.includes("`--")) {
      prevTableHeaderCells = cells;
      continue;
    }

    const tokenCell = cells[currentCols.tokenCol] ?? "";
    const lightCell = currentCols.lightCol !== undefined ? (cells[currentCols.lightCol] ?? "") : "";
    const darkCell = currentCols.darkCol !== undefined ? (cells[currentCols.darkCol] ?? "") : "";

    // Skip shorthand range rows like `--chart-1 .. --chart-5` where prose describes multiple series
    if (tokenCell.includes("..")) {
      continue;
    }

    const tokenMatches = [...tokenCell.matchAll(/`(--[a-zA-Z0-9_-]+)`/g)];
    if (tokenMatches.length === 0) {
      continue;
    }
    const lightMatches = [...lightCell.matchAll(/`([^`]+)`/g)].map((m) => m[1]?.trim() ?? "");
    const darkMatches = [...darkCell.matchAll(/`([^`]+)`/g)].map((m) => m[1]?.trim() ?? "");

    for (let idx = 0; idx < tokenMatches.length; idx += 1) {
      const name = tokenMatches[idx]?.[1];
      if (!name || name.includes("*")) {
        continue;
      }
      const lightVal =
        lightMatches[idx] ?? (tokenMatches.length === 1 ? lightMatches[0] : undefined);
      const darkVal = darkMatches[idx] ?? (tokenMatches.length === 1 ? darkMatches[0] : undefined);
      const lightCss = isCssLikeValue(lightVal) ? lightVal.replace(/\s+/g, " ") : undefined;
      const darkCss = isCssLikeValue(darkVal) ? darkVal.replace(/\s+/g, " ") : undefined;

      if (!seen.has(name)) {
        const tokenOffset = line.indexOf(name);
        const column = tokenOffset >= 0 ? tokenOffset + 1 : 1;
        seen.set(name, {
          name,
          file: relPath,
          line: lineNumber,
          column,
          ...(lightCss !== undefined ? { lightValue: lightCss } : {}),
          ...(darkCss !== undefined ? { darkValue: darkCss } : {}),
        });
      }
    }
  }

  return [...seen.values()].toSorted((a, b) => a.line - b.line || a.name.localeCompare(b.name));
}
