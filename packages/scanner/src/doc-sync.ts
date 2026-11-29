import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { CssTokenRecord } from "@kanon/core";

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
 * so inline prose mentions like `` `<!-- kanon:tokens:start -->` `` can never trigger block replacement.
 */
function findManagedTokenBlockBounds(content: string): MarkerBounds | undefined {
  const startMatch = /^[ \t]*<!--\s*kanon:tokens:start\s*-->[ \t]*$/m.exec(content);
  if (!startMatch || startMatch.index === undefined) {
    return undefined;
  }
  const afterStart = startMatch.index + startMatch[0].length;
  const rest = content.slice(afterStart);
  const endMatch = /^[ \t]*<!--\s*kanon:tokens:end\s*-->[ \t]*$/m.exec(rest);
  if (!endMatch || endMatch.index === undefined) {
    return undefined;
  }

  const endLineStartOffset = afterStart + endMatch.index;
  const startLine = content.slice(0, startMatch.index).split(/\r?\n/).length;
  const endLine = content.slice(0, endLineStartOffset).split(/\r?\n/).length;

  return {
    startLineEndOffset: afterStart,
    endLineStartOffset,
    startLine,
    endLine,
  };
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

/**
 * Ensures a file path to be mutated stays strictly within `boundaryRoot`.
 */
function assertWithinBoundary(boundaryRoot: string, targetAbsPath: string): void {
  const normRoot = path.resolve(boundaryRoot);
  const normTarget = path.resolve(targetAbsPath);
  const rel = path.relative(normRoot, normTarget);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `Refusing to write design doc outside repository boundary: "${targetAbsPath}" is outside "${normRoot}".`,
    );
  }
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

function isCssLikeValue(val: string | undefined): val is string {
  return (
    val !== undefined &&
    !/^\d+(?:\.\d+)?deg$/i.test(val) &&
    /^(oklch|rgb|hsl|#|var\(|--alpha\(|color-mix\(|\d+(?:\.\d+)?(?:px|rem|em|%|ms|s)$)/i.test(val)
  );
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

  const nextLines = lines.map((line) => {
    if (!line.trim().startsWith("|")) {
      return line;
    }
    const rawParts = line.split("|");
    // Support both trailing-pipe (`| a | b |` -> length >= 4) and pipe-less end (`| a | b` -> length === 3)
    if (rawParts.length < 3) {
      return line;
    }
    const firstCell = (rawParts[1] ?? "").trim();
    const secondCell = rawParts[2] ?? "";
    if (firstCell.includes("..")) {
      return line;
    }

    const tokenMatches = [...firstCell.matchAll(/`(--[a-zA-Z0-9_-]+)`/g)];
    if (tokenMatches.length === 0) {
      return line;
    }

    // Collect backticked value spans in the second cell so both single-token and multi-token rows can sync
    const valueMatches = [...secondCell.matchAll(/`([^`]+)`/g)];
    let cellUpdated = false;
    let nextSecondCell = secondCell;

    for (let idx = tokenMatches.length - 1; idx >= 0; idx -= 1) {
      const tokenName = tokenMatches[idx]?.[1];
      if (!tokenName || tokenName.includes("*")) {
        continue;
      }
      const cssToken = cssByName.get(tokenName);
      if (!cssToken) {
        remainingMissing.add(tokenName);
        continue;
      }
      if (!cssToken.lightValue) {
        continue;
      }

      const valMatch =
        valueMatches[idx] ?? (tokenMatches.length === 1 ? valueMatches[0] : undefined);
      const currentVal = valMatch?.[1]?.trim();
      if (
        valMatch &&
        valMatch.index !== undefined &&
        isCssLikeValue(currentVal) &&
        currentVal.replace(/\s+/g, " ") !== cssToken.lightValue
      ) {
        // Splice by offset instead of String.prototype.replace to avoid `$` substitution hazards
        const spanStart = valMatch.index;
        const spanEnd = spanStart + valMatch[0].length;
        nextSecondCell =
          nextSecondCell.slice(0, spanStart) +
          `\`${cssToken.lightValue}\`` +
          nextSecondCell.slice(spanEnd);
        updatedCount += 1;
        cellUpdated = true;
      }
    }

    if (cellUpdated) {
      rawParts[2] = nextSecondCell;
      return rawParts.join("|");
    }

    return line;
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
 * - Otherwise updates drifted CSS values in existing table rows without deleting human prose.
 * - Pass `initBlock: true` to append a managed block when markers are absent.
 */
export function syncDesignDoc(
  docAbsPath: string,
  cssTokens: readonly CssTokenRecord[],
  options?: { initBlock?: boolean; boundaryRoot?: string },
): DocSyncResult {
  if (options?.boundaryRoot) {
    assertWithinBoundary(options.boundaryRoot, docAbsPath);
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
