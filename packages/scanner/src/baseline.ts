import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Baseline, BaselineEntry, Diagnostic, SourceLocation } from "@kanon-ui/core";

export interface BaselineOptions {
  /** Repository root directory used to compute line-insensitive location keys for regression pinpointing. */
  rootDir?: string | undefined;
}

export interface BaselineDiff {
  /** Diagnostics not present in baseline or regressed beyond baselined watermark. */
  active: Diagnostic[];
  /** Diagnostics matched and within frozen baseline watermark. */
  baselined: Diagnostic[];
  /** Baseline entries no longer present in the codebase (debt paid down). */
  resolved: BaselineEntry[];
  /** Subset of `active` diagnostics representing watermark regressions over baseline. */
  regressions: Diagnostic[];
}

const COUNT_TRACKED_RULES = new Set([
  "kanon/undefined-token",
  "kanon/undefined-utility",
  "kanon/repeated-arbitrary-value",
  "kanon/shadow-ui",
  "kanon/invalid-ignore",
  "kanon/surface-topology-mismatch",
  "kanon/primitive-api-mismatch",
  "kanon/nested-card-entropy",
  "kanon/slop-cliche",
  "kanon/missing-tabular-nums",
  "kanon/optical-radius-mismatch",
  "kanon/dark-shadow-elevation",
  "kanon/facade-control",
]);

function createLineReader(rootDir: string | undefined): (relFile: string) => string[] | undefined {
  const cache = new Map<string, string[] | null>();
  return (relFile: string) => {
    if (!rootDir) {
      return undefined;
    }
    const cached = cache.get(relFile);
    if (cached !== undefined) {
      return cached ?? undefined;
    }
    const absPath = path.resolve(rootDir, relFile);
    if (!existsSync(absPath)) {
      cache.set(relFile, null);
      return undefined;
    }
    try {
      const lines = readFileSync(absPath, "utf8").split(/\r?\n/);
      cache.set(relFile, lines);
      return lines;
    } catch {
      cache.set(relFile, null);
      return undefined;
    }
  };
}

function computeLocationKeys(
  locations: readonly SourceLocation[],
  readLines: (relFile: string) => string[] | undefined,
): string[] {
  // Track occurrence index per (file, line) so multiple hits on the same line stay distinct
  const perLineIndex = new Map<string, number>();
  return locations.map((loc) => {
    const lineKey = `${loc.file}:${loc.line}`;
    const idxOnLine = perLineIndex.get(lineKey) ?? 0;
    perLineIndex.set(lineKey, idxOnLine + 1);

    const lines = readLines(loc.file);
    const rawLine = lines?.[loc.line - 1];
    if (rawLine !== undefined) {
      const normalizedLine = rawLine.trim().replace(/\s+/g, " ");
      const hasInlineSpan =
        loc.column !== undefined &&
        loc.endColumn !== undefined &&
        (loc.endLine === undefined || loc.endLine === loc.line) &&
        loc.endColumn > loc.column;
      // Always include surrounding normalized line context so identical tokens on different lines
      // stay distinguishable when new occurrences are inserted above baselined lines.
      const material = hasInlineSpan
        ? `${normalizedLine}\0${rawLine.slice((loc.column ?? 1) - 1, (loc.endColumn ?? 1) - 1).trim()}`
        : normalizedLine;
      const hash = createHash("sha256").update(material).digest("hex").slice(0, 12);
      return `${loc.file}::${hash}#${idxOnLine}`;
    }
    return `${loc.file}::L${loc.line}#${idxOnLine}`;
  });
}

function diffNewLocations(
  locations: readonly SourceLocation[],
  currentKeys: readonly string[],
  frozenKeys: readonly string[] | undefined,
  delta: number,
): SourceLocation[] {
  if (frozenKeys && frozenKeys.length > 0) {
    const remaining = new Map<string, number>();
    for (const k of frozenKeys) {
      remaining.set(k, (remaining.get(k) ?? 0) + 1);
    }
    const newLocs: SourceLocation[] = [];
    for (let i = 0; i < locations.length; i += 1) {
      const key = currentKeys[i];
      const loc = locations[i];
      if (!loc || key === undefined) {
        continue;
      }
      const count = remaining.get(key) ?? 0;
      if (count > 0) {
        remaining.set(key, count - 1);
      } else {
        newLocs.push(loc);
      }
    }
    if (newLocs.length > 0) {
      return newLocs;
    }
  }
  // Fallback for legacy baselines without `locationKeys`: surface the trailing `delta` occurrences
  return locations.slice(Math.max(0, locations.length - delta));
}

/**
 * Builds a deterministic, regression-aware Baseline snapshot from current diagnostics.
 * - Merged item rules (e.g. `kanon/token-drift`) store exact frozen `items`.
 * - Count-based rules store high-water `count` plus line-insensitive `locationKeys`
 *   so regressions pinpoint exact `newLocations`.
 */
export function createBaseline(
  diagnostics: readonly Diagnostic[],
  options?: BaselineOptions,
): Baseline {
  const readLines = createLineReader(options?.rootDir);
  const unique = new Map<string, BaselineEntry>();
  for (const d of diagnostics) {
    if (unique.has(d.fingerprint)) {
      continue;
    }
    const entry: BaselineEntry = {
      fingerprint: d.fingerprint,
      ruleId: d.ruleId,
      file: d.file,
      severity: d.severity,
    };
    if (d.items && d.items.length > 0) {
      entry.items = [...new Set(d.items)].toSorted();
    } else if (COUNT_TRACKED_RULES.has(d.ruleId) && d.locations && d.locations.length > 0) {
      entry.count = d.locations.length;
      entry.locationKeys = computeLocationKeys(d.locations, readLines).toSorted();
    }
    unique.set(d.fingerprint, entry);
  }

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    entries: [...unique.values()].toSorted((a, b) => a.fingerprint.localeCompare(b.fingerprint)),
  };
}

function withPrimaryLocation(diag: Diagnostic, loc: SourceLocation): Diagnostic {
  const next: Diagnostic = {
    ...diag,
    file: loc.file,
    line: loc.line,
  };
  if (loc.column !== undefined) {
    next.column = loc.column;
  } else {
    delete next.column;
  }
  if (loc.endLine !== undefined) {
    next.endLine = loc.endLine;
  } else {
    delete next.endLine;
  }
  if (loc.endColumn !== undefined) {
    next.endColumn = loc.endColumn;
  } else {
    delete next.endColumn;
  }
  return next;
}

/**
 * Partitions diagnostics against a frozen baseline so legacy repos only fail CI on new drift
 * or regressions exceeding frozen high-water marks.
 */
export function applyBaseline(
  diagnostics: readonly Diagnostic[],
  baseline: Baseline,
  options?: BaselineOptions,
): BaselineDiff {
  const readLines = createLineReader(options?.rootDir);
  const baselineByFingerprint = new Map(baseline.entries.map((e) => [e.fingerprint, e]));
  const currentFingerprints = new Set(diagnostics.map((d) => d.fingerprint));

  const active: Diagnostic[] = [];
  const baselined: Diagnostic[] = [];
  const regressions: Diagnostic[] = [];

  for (const d of diagnostics) {
    const entry = baselineByFingerprint.get(d.fingerprint);
    if (!entry) {
      active.push(d);
      continue;
    }

    // 1. Item-tracked merged diagnostics (e.g. token-drift): any newly drifted item is a regression
    if (entry.items && d.items) {
      const frozenItems = new Set(entry.items);
      const newIndices: number[] = [];
      const newItems: string[] = [];
      for (let i = 0; i < d.items.length; i += 1) {
        const item = d.items[i];
        if (item !== undefined && !frozenItems.has(item)) {
          newItems.push(item);
          newIndices.push(i);
        }
      }
      if (newItems.length > 0) {
        const alignedLocations =
          d.locations && d.locations.length === d.items.length
            ? newIndices
                .map((idx) => d.locations?.[idx])
                .filter((loc): loc is NonNullable<typeof loc> => loc !== undefined)
            : d.locations;
        const firstNew = alignedLocations?.[0];
        const base = firstNew ? withPrimaryLocation(d, firstNew) : d;
        const regressed: Diagnostic = {
          ...base,
          items: newItems,
          ...(alignedLocations
            ? { locations: alignedLocations, newLocations: alignedLocations }
            : {}),
          regression: {
            baselined: entry.items.length,
            current: d.items.length,
            delta: newItems.length,
          },
          message: `New regression beyond baseline (${newItems.join(", ")}): ${d.message}`,
        };
        active.push(regressed);
        regressions.push(regressed);
      } else {
        baselined.push(d);
      }
      continue;
    }

    // 2. Count-tracked diagnostics: exceeding frozen occurrence ceiling is a regression
    if (entry.count !== undefined) {
      const currentLocations = d.locations ?? [];
      const currentCount = currentLocations.length > 0 ? currentLocations.length : 1;
      if (currentCount > entry.count) {
        const delta = currentCount - entry.count;
        const currentKeys = computeLocationKeys(currentLocations, readLines);
        const newLocations =
          currentLocations.length > 0
            ? diffNewLocations(currentLocations, currentKeys, entry.locationKeys, delta)
            : [];
        const firstNew = newLocations[0];
        const base = firstNew ? withPrimaryLocation(d, firstNew) : d;
        const regressed: Diagnostic = {
          ...base,
          ...(newLocations.length > 0 ? { newLocations } : {}),
          regression: {
            baselined: entry.count,
            current: currentCount,
            delta,
          },
          message: `${d.message} (regression: +${delta} over baselined ${entry.count})`,
        };
        active.push(regressed);
        regressions.push(regressed);
      } else {
        baselined.push(d);
      }
      continue;
    }

    // 3. Exact fingerprint match (including legacy v0.1 baselines without watermarks)
    baselined.push(d);
  }

  const resolved = baseline.entries.filter((entry) => !currentFingerprints.has(entry.fingerprint));

  return { active, baselined, resolved, regressions };
}
