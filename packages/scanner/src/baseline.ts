import type { Baseline, BaselineEntry, Diagnostic } from "@kanon/core";

export interface BaselineDiff {
  /** Diagnostics not present in baseline (new regressions). */
  active: Diagnostic[];
  /** Diagnostics matched and frozen by the baseline. */
  baselined: Diagnostic[];
  /** Baseline entries no longer present in the codebase (debt paid down). */
  resolved: BaselineEntry[];
}

/**
 * Builds a deterministic Baseline snapshot from current diagnostics.
 */
export function createBaseline(diagnostics: readonly Diagnostic[]): Baseline {
  const unique = new Map<string, BaselineEntry>();
  for (const d of diagnostics) {
    if (!unique.has(d.fingerprint)) {
      unique.set(d.fingerprint, {
        fingerprint: d.fingerprint,
        ruleId: d.ruleId,
        file: d.file,
        severity: d.severity,
      });
    }
  }

  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    entries: [...unique.values()].toSorted((a, b) => a.fingerprint.localeCompare(b.fingerprint)),
  };
}

/**
 * Partitions diagnostics against a frozen baseline so legacy repos only fail CI on new drift.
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
    if (baselineByFingerprint.has(d.fingerprint)) {
      baselined.push(d);
    } else {
      active.push(d);
    }
  }

  const resolved = baseline.entries.filter((entry) => !currentFingerprints.has(entry.fingerprint));

  return { active, baselined, resolved };
}
