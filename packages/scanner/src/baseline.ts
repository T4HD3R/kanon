import type { Baseline, BaselineEntry, Diagnostic } from "@kanon-ui/core";

export interface BaselineDiff {
  /** Diagnostics not present in baseline or regressed beyond baselined watermark. */
  active: Diagnostic[];
  /** Diagnostics matched and within frozen baseline watermark. */
  baselined: Diagnostic[];
  /** Baseline entries no longer present in the codebase (debt paid down). */
  resolved: BaselineEntry[];
}

const COUNT_TRACKED_RULES = new Set([
  "kanon/undefined-token",
  "kanon/repeated-arbitrary-value",
  "kanon/shadow-ui",
]);

/**
 * Builds a deterministic, regression-aware Baseline snapshot from current diagnostics.
 * - Merged item rules (e.g. `kanon/token-drift`) store exact frozen `items`.
 * - Count-based rules (`kanon/undefined-token`, `kanon/repeated-arbitrary-value`, `kanon/shadow-ui`) store high-water `count`.
 */
export function createBaseline(diagnostics: readonly Diagnostic[]): Baseline {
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
    }
    unique.set(d.fingerprint, entry);
  }

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    entries: [...unique.values()].toSorted((a, b) => a.fingerprint.localeCompare(b.fingerprint)),
  };
}

/**
 * Partitions diagnostics against a frozen baseline so legacy repos only fail CI on new drift
 * or regressions exceeding frozen high-water marks.
 */
export function applyBaseline(
  diagnostics: readonly Diagnostic[],
  baseline: Baseline,
): BaselineDiff {
  const baselineByFingerprint = new Map(baseline.entries.map((e) => [e.fingerprint, e]));
  const currentFingerprints = new Set(diagnostics.map((d) => d.fingerprint));

  const active: Diagnostic[] = [];
  const baselined: Diagnostic[] = [];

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
        active.push({
          ...d,
          line: alignedLocations?.[0]?.line ?? d.line,
          items: newItems,
          ...(alignedLocations ? { locations: alignedLocations } : {}),
          message: `New regression beyond baseline (${newItems.join(", ")}): ${d.message}`,
        });
      } else {
        baselined.push(d);
      }
      continue;
    }

    // 2. Count-tracked diagnostics: exceeding frozen occurrence ceiling is a regression
    if (entry.count !== undefined) {
      const currentCount = d.locations?.length ?? 1;
      if (currentCount > entry.count) {
        const delta = currentCount - entry.count;
        active.push({
          ...d,
          message: `${d.message} (regression: +${delta} over baselined ${entry.count})`,
        });
      } else {
        baselined.push(d);
      }
      continue;
    }

    // 3. Exact fingerprint match (including legacy v0.1 baselines without watermarks)
    baselined.push(d);
  }

  const resolved = baseline.entries.filter((entry) => !currentFingerprints.has(entry.fingerprint));

  return { active, baselined, resolved };
}
