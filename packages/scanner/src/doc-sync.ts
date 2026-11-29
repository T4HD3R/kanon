import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { CssTokenRecord } from "@kanon/core";

export const KANON_TOKENS_START = "<!-- kanon:tokens:start -->";
export const KANON_TOKENS_END = "<!-- kanon:tokens:end -->";

export interface DocSyncResult {
  mode: "managed-block" | "inline-rows" | "init-block" | "skipped";
  updated: boolean;
  updatedCount: number;
  remainingMissing: string[];
}

export function hasManagedTokenBlock(content: string): boolean {
  const startIdx = content.indexOf(KANON_TOKENS_START);
  const endIdx = content.indexOf(KANON_TOKENS_END);
  return startIdx !== -1 && endIdx !== -1 && endIdx > startIdx;
}

/**
 * Renders a deterministic Markdown token table derived from CSS source-of-truth tokens.
 * The format matches `scanDesignDoc` so a synced table always passes `kanon/token-drift`.
 */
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
    // Preserve leading/trailing empty segments from Markdown pipes
    if (rawParts.length < 4) {
      return line;
    }
    const firstCell = (rawParts[1] ?? "").trim();
    const secondCell = rawParts[2] ?? "";
    if (firstCell.includes("..")) {
      return line;
    }

    const tokenMatches = [...firstCell.matchAll(/`(--[a-zA-Z0-9_-]+)`/g)];
    if (tokenMatches.length !== 1) {
      for (const m of tokenMatches) {
        const tokName = m[1];
        if (tokName && !tokName.includes("*") && !cssByName.has(tokName)) {
          remainingMissing.add(tokName);
        }
      }
      return line;
    }

    const tokenName = tokenMatches[0]?.[1];
    if (!tokenName || tokenName.includes("*")) {
      return line;
    }

    const cssToken = cssByName.get(tokenName);
    if (!cssToken) {
      remainingMissing.add(tokenName);
      return line;
    }
    if (!cssToken.lightValue) {
      return line;
    }

    const valMatch = secondCell.match(/`([^`]+)`/);
    const currentVal = valMatch?.[1]?.trim();
    const isCssLike =
      currentVal !== undefined &&
      !/^\d+(?:\.\d+)?deg$/i.test(currentVal) &&
      /^(oklch|rgb|hsl|#|var\(|--alpha\(|color-mix\(|\d+(?:\.\d+)?(?:px|rem|em|%|ms|s)$)/i.test(
        currentVal,
      );

    if (isCssLike && currentVal.replace(/\s+/g, " ") !== cssToken.lightValue) {
      rawParts[2] = secondCell.replace(/`[^`]+`/, `\`${cssToken.lightValue}\``);
      updatedCount += 1;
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
 * - If `<!-- kanon:tokens:start/end -->` markers exist, regenerates the managed table in place.
 * - Otherwise updates drifted CSS values in existing table rows without deleting human prose.
 * - Pass `initBlock: true` to append a managed block when markers are absent.
 */
export function syncDesignDoc(
  docAbsPath: string,
  cssTokens: readonly CssTokenRecord[],
  options?: { initBlock?: boolean },
): DocSyncResult {
  const exists = existsSync(docAbsPath);
  const initBlock = options?.initBlock ?? false;

  if (!exists) {
    if (!initBlock) {
      return { mode: "skipped", updated: false, updatedCount: 0, remainingMissing: [] };
    }
    const table = renderManagedTokenTable(cssTokens);
    const created = ["# Design Tokens", "", KANON_TOKENS_START, table, KANON_TOKENS_END, ""].join(
      "\n",
    );
    writeFileSync(docAbsPath, created, "utf8");
    return {
      mode: "init-block",
      updated: true,
      updatedCount: cssTokens.filter((t) => Boolean(t.lightValue)).length,
      remainingMissing: [],
    };
  }

  const content = readFileSync(docAbsPath, "utf8");
  const eol = content.includes("\r\n") ? "\r\n" : "\n";

  if (hasManagedTokenBlock(content)) {
    const startIdx = content.indexOf(KANON_TOKENS_START);
    const endIdx = content.indexOf(KANON_TOKENS_END);
    const table = renderManagedTokenTable(cssTokens).replace(/\n/g, eol);
    const nextContent =
      content.slice(0, startIdx + KANON_TOKENS_START.length) +
      eol +
      table +
      eol +
      content.slice(endIdx);
    const updated = nextContent !== content;
    if (updated) {
      writeFileSync(docAbsPath, nextContent, "utf8");
    }
    return {
      mode: "managed-block",
      updated,
      updatedCount: cssTokens.filter((t) => Boolean(t.lightValue)).length,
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
      updatedCount: cssTokens.filter((t) => Boolean(t.lightValue)).length,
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
