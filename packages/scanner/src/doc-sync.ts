import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { CssTokenRecord } from "@kanon-ui/core";
import { assertWithinBoundary } from "./config-discovery.js";
import {
  detectTableColumnMap,
  isCssLikeValue,
  isMarkdownTableSeparator,
  type TableColumnMap,
} from "./doc-scanner.js";

export const KANON_TOKENS_START = "<!-- kanon:tokens:start -->";
export const KANON_TOKENS_END = "<!-- kanon:tokens:end -->";

export interface DocSyncResult {
  mode: "managed-block" | "inline-rows" | "init-block" | "skipped";
  updated: boolean;
  updatedCount: number;
  remainingMissing: string[];
}

interface MarkerBounds {
  startLineEndOffset: number;
  endLineStartOffset: number;
  startLine: number;
  endLine: number;
}

/**
 * Finds standalone marker lines (`<!-- kanon:tokens:start -->` followed by `<!-- kanon:tokens:end -->`)
 * outside Markdown fenced code blocks so inline prose or docs examples never trigger replacement.
 */
function findManagedTokenBlockBounds(content: string): MarkerBounds | undefined {
  const lineRegex = /[^\r\n]*(?:\r?\n|$)/g;
  let activeFence: { char: "`" | "~"; len: number } | undefined;
  let startInfo: { endOffset: number; line: number } | undefined;

  let lineNumber = 0;
  let match: RegExpExecArray | null;
  while ((match = lineRegex.exec(content)) !== null) {
    const rawLine = match[0];
    if (rawLine.length === 0) {
      break;
    }
    lineNumber += 1;
    const lineText = rawLine.replace(/\r?\n$/, "");
    const trimmed = lineText.trim();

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
      continue;
    }

    if (activeFence) {
      continue;
    }

    if (!startInfo && /^<!--\s*kanon:tokens:start\s*-->$/.test(trimmed)) {
      startInfo = { endOffset: match.index + lineText.length, line: lineNumber };
    } else if (startInfo && /^<!--\s*kanon:tokens:end\s*-->$/.test(trimmed)) {
      return {
        startLineEndOffset: startInfo.endOffset,
        endLineStartOffset: match.index,
        startLine: startInfo.line,
        endLine: lineNumber,
      };
    }
  }

  return undefined;
}

export function getManagedTokenBlockLineRange(
  content: string,
): { startLine: number; endLine: number } | undefined {
  const bounds = findManagedTokenBlockBounds(content);
  return bounds ? { startLine: bounds.startLine, endLine: bounds.endLine } : undefined;
}

export function hasManagedTokenBlock(content: string): boolean {
  return findManagedTokenBlockBounds(content) !== undefined;
}

function renderManagedTokenTable(cssTokens: readonly CssTokenRecord[]): string {
  const rows = cssTokens.filter((t) => Boolean(t.lightValue));
  const lines: string[] = ["| Token | Light Value | Dark Value |", "| :--- | :--- | :--- |"];
  for (const tok of rows) {
    const light = tok.lightValue ? `\`${tok.lightValue}\`` : "-";
    const dark = tok.darkValue ? `\`${tok.darkValue}\`` : "-";
    lines.push(`| \`${tok.name}\` | ${light} | ${dark} |`);
  }
  return lines.join("\n");
}

function syncCellValues(
  cellText: string,
  tokenNames: readonly (string | undefined)[],
  cssByName: ReadonlyMap<string, CssTokenRecord>,
  field: "lightValue" | "darkValue",
  remainingMissing: Set<string>,
): { nextCell: string; updatedCount: number } {
  const valueMatches = [...cellText.matchAll(/`([^`]+)`/g)];
  let nextCell = cellText;
  let updatedCount = 0;

  for (let idx = tokenNames.length - 1; idx >= 0; idx -= 1) {
    const tokenName = tokenNames[idx];
    if (!tokenName || tokenName.includes("*")) {
      continue;
    }
    const cssToken = cssByName.get(tokenName);
    if (!cssToken) {
      if (field === "lightValue") {
        remainingMissing.add(tokenName);
      }
      continue;
    }
    const expected = cssToken[field];
    if (!expected) {
      continue;
    }

    const valMatch = valueMatches[idx] ?? (tokenNames.length === 1 ? valueMatches[0] : undefined);
    const currentVal = valMatch?.[1]?.trim();
    if (
      valMatch &&
      valMatch.index !== undefined &&
      isCssLikeValue(currentVal) &&
      currentVal.replace(/\s+/g, " ") !== expected
    ) {
      // Splice by offset instead of String.prototype.replace to avoid `$` substitution hazards
      const spanStart = valMatch.index;
      const spanEnd = spanStart + valMatch[0].length;
      nextCell = `${nextCell.slice(0, spanStart)}\`${expected}\`${nextCell.slice(spanEnd)}`;
      updatedCount += 1;
    }
  }

  return { nextCell, updatedCount };
}

function syncInlineRows(
  content: string,
  cssTokens: readonly CssTokenRecord[],
): { nextContent: string; updatedCount: number; remainingMissing: string[] } {
  const cssByName = new Map(cssTokens.map((t) => [t.name, t]));
  const lines = content.split(/\r?\n/);
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  let updatedCount = 0;
  const remainingMissing = new Set<string>();

  let activeFence: { char: "`" | "~"; len: number } | undefined;
  let currentCols: TableColumnMap = { tokenCol: 0, lightCol: 1 };
  let prevHeaderCells: string[] | undefined;

  const nextLines = lines.map((line) => {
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
      prevHeaderCells = undefined;
      return line;
    }

    if (activeFence) {
      return line;
    }

    if (!trimmed.startsWith("|")) {
      currentCols = { tokenCol: 0, lightCol: 1 };
      prevHeaderCells = undefined;
      return line;
    }

    const rawParts = line.split("|");
    // Support both trailing-pipe (`| a | b |` -> length >= 4) and pipe-less end (`| a | b` -> length === 3)
    if (rawParts.length < 3) {
      return line;
    }

    const trimmedCells = trimmed
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());

    if (isMarkdownTableSeparator(trimmedCells)) {
      if (prevHeaderCells) {
        const detected = detectTableColumnMap(prevHeaderCells);
        if (detected) {
          currentCols = detected;
        }
      }
      return line;
    }

    if (!trimmed.includes("`--")) {
      prevHeaderCells = trimmedCells;
      return line;
    }

    // rawParts[0] is before the leading pipe, so column `c` lives at `rawParts[c + 1]`
    const tokenPartIdx = currentCols.tokenCol + 1;
    const lightPartIdx = currentCols.lightCol !== undefined ? currentCols.lightCol + 1 : undefined;
    const darkPartIdx = currentCols.darkCol !== undefined ? currentCols.darkCol + 1 : undefined;

    const tokenCell = (rawParts[tokenPartIdx] ?? "").trim();
    if (tokenCell.includes("..")) {
      return line;
    }

    const tokenMatches = [...tokenCell.matchAll(/`(--[a-zA-Z0-9_-]+)`/g)];
    if (tokenMatches.length === 0) {
      return line;
    }
    const tokenNames = tokenMatches.map((m) => m[1]);

    let rowChanged = false;
    if (lightPartIdx !== undefined && lightPartIdx < rawParts.length) {
      const lightRes = syncCellValues(
        rawParts[lightPartIdx] ?? "",
        tokenNames,
        cssByName,
        "lightValue",
        remainingMissing,
      );
      if (lightRes.updatedCount > 0) {
        rawParts[lightPartIdx] = lightRes.nextCell;
        updatedCount += lightRes.updatedCount;
        rowChanged = true;
      }
    }

    if (darkPartIdx !== undefined && darkPartIdx < rawParts.length) {
      const darkRes = syncCellValues(
        rawParts[darkPartIdx] ?? "",
        tokenNames,
        cssByName,
        "darkValue",
        remainingMissing,
      );
      if (darkRes.updatedCount > 0) {
        rawParts[darkPartIdx] = darkRes.nextCell;
        updatedCount += darkRes.updatedCount;
        rowChanged = true;
      }
    }

    return rowChanged ? rawParts.join("|") : line;
  });

  return {
    nextContent: nextLines.join(eol),
    updatedCount,
    remainingMissing: [...remainingMissing].toSorted(),
  };
}

/**
 * Synchronizes a Markdown design doc against CSS source-of-truth tokens.
 * - Enforces repository boundary containment before any write.
 * - If standalone `<!-- kanon:tokens:start/end -->` markers exist, regenerates the managed table in place.
 * - Otherwise updates drifted light/dark CSS values in existing table rows without deleting human prose.
 * - Pass `initBlock: true` to append a managed block when markers are absent.
 */
export function syncDesignDoc(
  docAbsPath: string,
  cssTokens: readonly CssTokenRecord[],
  options?: { initBlock?: boolean; boundaryRoot?: string },
): DocSyncResult {
  if (options?.boundaryRoot) {
    assertWithinBoundary(options.boundaryRoot, docAbsPath, "design doc");
  }

  const exists = existsSync(docAbsPath);
  const initBlock = options?.initBlock ?? false;
  const syncableTokenCount = cssTokens.filter((t) => Boolean(t.lightValue)).length;

  if (!exists) {
    if (!initBlock) {
      return { mode: "skipped", updated: false, updatedCount: 0, remainingMissing: [] };
    }
    const table = renderManagedTokenTable(cssTokens);
    const created = ["# Design Tokens", "", KANON_TOKENS_START, table, KANON_TOKENS_END, ""].join(
      "\n",
    );
    mkdirSync(path.dirname(docAbsPath), { recursive: true });
    writeFileSync(docAbsPath, created, "utf8");
    return {
      mode: "init-block",
      updated: true,
      updatedCount: syncableTokenCount,
      remainingMissing: [],
    };
  }

  const content = readFileSync(docAbsPath, "utf8");
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const bounds = findManagedTokenBlockBounds(content);

  if (bounds) {
    const table = renderManagedTokenTable(cssTokens).replace(/\n/g, eol);
    const nextContent =
      content.slice(0, bounds.startLineEndOffset) +
      eol +
      table +
      eol +
      content.slice(bounds.endLineStartOffset);
    const updated = nextContent !== content;
    if (updated) {
      writeFileSync(docAbsPath, nextContent, "utf8");
    }
    return {
      mode: "managed-block",
      updated,
      updatedCount: updated ? syncableTokenCount : 0,
      remainingMissing: [],
    };
  }

  if (initBlock) {
    const table = renderManagedTokenTable(cssTokens).replace(/\n/g, eol);
    const trimmed = content.trimEnd();
    const nextContent = `${trimmed}${eol}${eol}${KANON_TOKENS_START}${eol}${table}${eol}${KANON_TOKENS_END}${eol}`;
    writeFileSync(docAbsPath, nextContent, "utf8");
    return {
      mode: "init-block",
      updated: true,
      updatedCount: syncableTokenCount,
      remainingMissing: [],
    };
  }

  const { nextContent, updatedCount, remainingMissing } = syncInlineRows(content, cssTokens);
  const updated = updatedCount > 0 && nextContent !== content;
  if (updated) {
    writeFileSync(docAbsPath, nextContent, "utf8");
  }
  return {
    mode: "inline-rows",
    updated,
    updatedCount,
    remainingMissing,
  };
}
