import {
  type Diagnostic,
  type Inventory,
  KANON_PATHS,
  type KanonConfig,
  type PrimitiveRecord,
  type RawTagHint,
  type SourceLocation,
} from "@kanon-ui/core";
import { resolvePrimitiveImportPath } from "./context-renderer.js";
import { evaluateV2Rules, type V2EvaluateContext } from "./v2-rules.js";

const SHADOW_PRIMITIVE_PATTERNS: ReadonlyArray<{ primitive: string; pattern: RegExp }> = [
  { primitive: "card", pattern: /(?:^|-)(?:panel|card)(?:-|$)/ },
  { primitive: "table", pattern: /(?:^|-)table(?:-|$)/ },
  { primitive: "button", pattern: /(?:^|-)(?:btn|button)(?:-|$)/ },
  { primitive: "badge", pattern: /(?:^|-)(?:badge|pill|chip)(?:-|$)/ },
  { primitive: "tabs", pattern: /(?:^|-)tabs?(?:-|$)/ },
];

// Library-namespaced runtime CSS variable prefixes that cannot collide with shadcn semantic
// design tokens (deliberately excludes `--popover-`, `--dialog-`, `--select-`, `--menu-`,
// `--tooltip-`, `--drawer-`, `--color-`, `--text-`, `--radius-`, `--font-`, `--shadow-`).
const BUILTIN_EXTERNAL_TOKEN_PREFIXES = [
  "--tw-",
  "--radix-",
  "--shiki-",
  "--vaul-",
  "--sonner-",
  "--number-flow-",
  "--cmdk-",
  "--popup-",
  "--positioner-",
  "--preview-card-",
  "--combobox-",
  "--autocomplete-",
  "--menubar-",
  "--context-menu-",
  "--meter-",
  "--progress-",
  "--slider-",
  "--switch-",
  "--tabs-",
  "--tab-",
  "--active-tab-",
];

// Exact verified Base UI / Floating UI / Sonner runtime CSS custom properties.
// Tailwind v4 default `@theme` tokens (`--spacing`, `--color-black`, `--color-white`,
// `--default-font-family`, etc.) flow exclusively through `css-scanner.ts` so
// `@theme { --*: initial; }` and `@import "tailwindcss" theme(none);` are faithfully honored.
const BUILTIN_EXTERNAL_TOKENS = new Set([
  // Base UI / Floating UI anchor & transform runtime vars
  "--anchor-width",
  "--anchor-height",
  "--available-width",
  "--available-height",
  "--transform-origin",
  // Base UI accordion / collapsible runtime measurements
  "--accordion-panel-height",
  "--accordion-panel-width",
  "--collapsible-panel-height",
  "--collapsible-panel-width",
  // Base UI / Sonner toast runtime variables
  "--toast-index",
  "--toast-offset-y",
  "--toast-height",
  "--toast-frontmost-height",
  "--toast-swipe-movement-x",
  "--toast-swipe-movement-y",
  // Base UI scroll-area & dialog/layout runtime variables
  "--scroll-area-overflow-y-start",
  "--scroll-area-overflow-y-end",
  "--scroll-area-overflow-x-start",
  "--scroll-area-overflow-x-end",
  "--nested-dialogs",
  "--nested-drawers",
  "--drawer-swipe-progress",
  "--drawer-swipe-strength",
  "--drawer-swipe-movement-x",
  "--drawer-swipe-movement-y",
  "--backdrop-opacity",
  "--footer-height",
  "--header-height",
]);

function toPascalComponentName(primitiveName: string): string {
  return primitiveName
    .split("-")
    .map((part) => (part[0] ? `${part[0].toUpperCase()}${part.slice(1)}` : ""))
    .join("");
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = Array.from({ length: n + 1 }, () => 0);
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[n] ?? Math.max(m, n);
}

function findNearestTokensMulti(
  missingList: readonly string[],
  candidatesPool: ReadonlySet<string>,
  cache: Map<string, string[]>,
  maxResults = 5,
): string[] {
  const cacheKey = missingList.join("|");
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const bestScoreByToken = new Map<string, number>();

  for (const missing of missingList) {
    const needle = missing.toLowerCase();
    const nsMatch = /^(--[a-z0-9]+-)/.exec(needle);
    const namespace = nsMatch?.[1];
    const maxAllowed = Math.max(3, Math.floor(needle.length * 0.45));

    for (const candidate of candidatesPool) {
      const lower = candidate.toLowerCase();
      const dist = levenshtein(needle, lower);
      const sameNs =
        (namespace !== undefined && lower.startsWith(namespace)) ||
        needle.startsWith(`${lower}-`) ||
        lower.startsWith(`${needle}-`);
      if (dist <= maxAllowed || (sameNs && dist <= maxAllowed + 4)) {
        const score = dist + (sameNs ? -3 : 0);
        const prev = bestScoreByToken.get(candidate);
        if (prev === undefined || score < prev) {
          bestScoreByToken.set(candidate, score);
        }
      }
    }
  }

  const result = [...bestScoreByToken.entries()]
    .toSorted(([tokA, scoreA], [tokB, scoreB]) => scoreA - scoreB || tokA.localeCompare(tokB))
    .slice(0, maxResults)
    .map(([token]) => token);
  cache.set(cacheKey, result);
  return result;
}

export function matchShadowPrimitive(
  className: string,
  installedPrimitives: ReadonlySet<string>,
): string | undefined {
  for (const { primitive, pattern } of SHADOW_PRIMITIVE_PATTERNS) {
    if (installedPrimitives.has(primitive) && pattern.test(className)) {
      return primitive;
    }
  }
  return undefined;
}

function isKnownExternalToken(token: string, userAllowlist: readonly string[]): boolean {
  if (BUILTIN_EXTERNAL_TOKENS.has(token)) {
    return true;
  }
  if (BUILTIN_EXTERNAL_TOKEN_PREFIXES.some((prefix) => token.startsWith(prefix))) {
    return true;
  }
  for (const entry of userAllowlist) {
    if (entry.endsWith("*")) {
      if (token.startsWith(entry.slice(0, -1))) {
        return true;
      }
    } else if (token === entry) {
      return true;
    }
  }
  return false;
}

function pickPrimaryComponentExport(exports: readonly string[], fallbackName: string): string {
  if (exports.includes(fallbackName)) {
    return fallbackName;
  }
  const pascal = exports.find((e) => /^[A-Z][a-zA-Z0-9]*$/.test(e));
  return pascal ?? fallbackName;
}

function pickMatchingExport(
  exports: readonly string[],
  preferredNames: readonly string[],
  fallbackPattern?: RegExp,
): string | undefined {
  for (const preferred of preferredNames) {
    if (exports.includes(preferred)) {
      return preferred;
    }
  }
  if (fallbackPattern) {
    return exports.find((e) => /^[A-Z][a-zA-Z0-9]*$/.test(e) && fallbackPattern.test(e));
  }
  return undefined;
}

function selectButtonReplacement(
  hint: RawTagHint | undefined,
  installed: ReadonlySet<string>,
  primitiveByName: ReadonlyMap<string, PrimitiveRecord>,
  config: Pick<KanonConfig, "uiDir" | "uiImportAliases">,
): { componentName: string; importSource: string } {
  const resolveImport = (primName: string) => {
    const prim = primitiveByName.get(primName);
    return (
      prim?.importSpecifier ??
      resolvePrimitiveImportPath(prim?.file ?? `${config.uiDir}/${primName}.tsx`, config)
    );
  };

  if (hint === "toggle" && installed.has("toggle-group")) {
    const prim = primitiveByName.get("toggle-group");
    const sym = pickMatchingExport(
      prim?.exports ?? [],
      ["ToggleGroupItem", "Toggle"],
      /(?:Item|Toggle)$/,
    );
    if (sym) {
      return { componentName: sym, importSource: resolveImport("toggle-group") };
    }
  }
  if (hint === "tab" && installed.has("tabs")) {
    const prim = primitiveByName.get("tabs");
    const sym = pickMatchingExport(
      prim?.exports ?? [],
      ["TabsTrigger", "TabsTab"],
      /(?:Trigger|Tab)$/,
    );
    if (sym) {
      return { componentName: sym, importSource: resolveImport("tabs") };
    }
  }
  if (hint === "radio" && installed.has("radio-group")) {
    const prim = primitiveByName.get("radio-group");
    const sym = pickMatchingExport(
      prim?.exports ?? [],
      ["RadioGroupItem", "Radio"],
      /(?:Item|Radio)$/,
    );
    if (sym) {
      return { componentName: sym, importSource: resolveImport("radio-group") };
    }
  }

  const buttonPrim = primitiveByName.get("button");
  return {
    componentName: pickPrimaryComponentExport(buttonPrim?.exports ?? [], "Button"),
    importSource: resolveImport("button"),
  };
}

function dominantButtonHint(hints: ReadonlyArray<RawTagHint | undefined>): RawTagHint | undefined {
  const counts: Record<"toggle" | "tab" | "radio" | "button", number> = {
    toggle: 0,
    tab: 0,
    radio: 0,
    button: 0,
  };
  for (const h of hints) {
    if (h === "toggle" || h === "tab" || h === "radio") {
      counts[h] += 1;
    } else {
      counts.button += 1;
    }
  }
  let best: "toggle" | "tab" | "radio" | undefined;
  let bestCount = 0;
  for (const kind of ["toggle", "tab", "radio"] as const) {
    if (counts[kind] > bestCount) {
      best = kind;
      bestCount = counts[kind];
    }
  }
  // Only override <Button> when semantic triggers strictly outnumber plain <button> elements
  return best && bestCount > counts.button ? best : undefined;
}

export interface BrokenAssetFinding {
  id: string;
  path: string;
  reason: string;
}

export interface EvaluateOptions {
  /** Superset of tokens declared in CSS, Tailwind default theme, and inline assignments. */
  definedTokens: ReadonlySet<string>;
  /** Effective `@theme` tokens for nearest-candidate lookup on `undefined-utility`. */
  themeTokens?: ReadonlySet<string>;
  /** Line range of managed `<!-- kanon:tokens:start/end -->` block in config.designDoc, if present. */
  managedDocBlockRange?: { startLine: number; endLine: number };
  /** Custom CSS classes explicitly suppressed via inline `kanon-ignore kanon/shadow-ui`. */
  ignoredShadowClasses?: ReadonlySet<string>;
  /** Files explicitly suppressed for `kanon/god-view` in header comments. */
  ignoredGodViewFiles?: ReadonlySet<string>;
  /** Files explicitly suppressed for `kanon/state-soup` at component declaration or first useState. */
  ignoredStateSoupFiles?: ReadonlySet<string>;
  /** True when `.kanon/config.json`, `components.json`, or explicit config expects `cssEntry` to exist. */
  expectCssEntry?: boolean;
  /** Missing or out-of-boundary asset entries detected from `.kanon/assets.json`. */
  brokenAssets?: readonly BrokenAssetFinding[];
  /** Kanon 2.0 active Canon manifest and locked AppShell context. */
  v2Context?: V2EvaluateContext | undefined;
}

/**
 * Evaluates deterministic Kanon production UI rules against a repository inventory.
 *
 * Every diagnostic carries:
 * - exact 1-based `file:line:column` (and `endLine`/`endColumn` when available)
 * - stable `fingerprint` for baseline freezing
 * - full `locations` when spanning multiple sites
 * - discriminated-union `fix` action for AI agents
 */
export function evaluateRules(
  inventory: Inventory,
  config: KanonConfig,
  options?: EvaluateOptions,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const primitiveByName = new Map(inventory.primitives.map((p) => [p.name, p]));
  const installed = new Set(primitiveByName.keys());
  const definedTokens = options?.definedTokens ?? new Set(inventory.cssTokens.map((t) => t.name));
  const projectTokenPool = new Set(inventory.cssTokens.map((t) => t.name));
  const candidatePool = projectTokenPool.size > 0 ? projectTokenPool : definedTokens;
  const themeCandidatePool = options?.themeTokens ?? candidatePool;
  const tokenCandidateCache = new Map<string, string[]>();
  const themeCandidateCache = new Map<string, string[]>();

  const cssEntryLabel = inventory.cssEntry ?? config.cssEntry;
  const primaryTokenFile = inventory.primaryTokenFile ?? cssEntryLabel;
  const primaryTokenBlock = inventory.primaryTokenBlock ?? ":root";

  // 0a. [error] Configured CSS token entry missing on disk (prevents silent false-green undefined-token skip)
  if (config.rules.missingCssEntry !== "off" && options?.expectCssEntry && !inventory.cssEntry) {
    diagnostics.push({
      ruleId: "kanon/missing-css-entry",
      severity: config.rules.missingCssEntry,
      file: config.cssEntry,
      line: 1,
      column: 1,
      fingerprint: `kanon/missing-css-entry::${config.cssEntry}`,
      message: `Configured CSS entry "${config.cssEntry}" was not found on disk; token verification cannot run.`,
      fix: {
        kind: "refactor",
        target: config.cssEntry,
        file: KANON_PATHS.config,
        summary: `Update "cssEntry" in ${KANON_PATHS.config} (or tailwind.css in components.json) to point to your real Tailwind CSS entry file.`,
      },
    });
  }

  // 0b. [error] Broken asset manifest entries in `.kanon/assets.json`
  if (config.rules.brokenAsset !== "off" && options?.brokenAssets) {
    for (const asset of options.brokenAssets) {
      diagnostics.push({
        ruleId: "kanon/broken-asset",
        severity: config.rules.brokenAsset,
        file: KANON_PATHS.assets,
        line: 1,
        column: 1,
        fingerprint: `kanon/broken-asset::${asset.id}::${asset.path}`,
        message: `Asset "${asset.id}" (${asset.path}) in ${KANON_PATHS.assets} is invalid: ${asset.reason}.`,
        fix: {
          kind: "refactor",
          target: asset.path,
          file: KANON_PATHS.assets,
          summary: `Restore "${asset.path}" or remove stale entry "${asset.id}" from ${KANON_PATHS.assets}.`,
        },
      });
    }
  }

  // 1. [error] Doc-to-code token drift — merged into ONE actionable diagnostic per design doc
  if (config.rules.tokenDrift !== "off" && inventory.docTokens.length > 0) {
    const cssTokenByName = new Map(inventory.cssTokens.map((t) => [t.name, t]));
    const missingNames: string[] = [];
    const driftedNames: string[] = [];
    const driftEntries: Array<{ name: string; location: SourceLocation }> = [];
    const docFile = inventory.docTokens[0]?.file ?? config.designDoc;

    for (const docToken of inventory.docTokens) {
      const cssToken = cssTokenByName.get(docToken.name);
      if (!cssToken) {
        missingNames.push(docToken.name);
        driftEntries.push({
          name: docToken.name,
          location: {
            file: docToken.file,
            line: docToken.line,
            column: docToken.column ?? 1,
          },
        });
      } else {
        const lightDrifted =
          Boolean(docToken.lightValue) &&
          Boolean(cssToken.lightValue) &&
          docToken.lightValue !== cssToken.lightValue;
        const darkDrifted =
          Boolean(docToken.darkValue) &&
          Boolean(cssToken.darkValue) &&
          docToken.darkValue !== cssToken.darkValue;
        if (lightDrifted || darkDrifted) {
          driftedNames.push(docToken.name);
          driftEntries.push({
            name: docToken.name,
            location: {
              file: docToken.file,
              line: docToken.line,
              column: docToken.column ?? 1,
            },
          });
        }
      }
    }

    const totalDrifted = missingNames.length + driftedNames.length;
    if (totalDrifted > 0) {
      const parts: string[] = [];
      if (missingNames.length > 0) {
        parts.push(`${missingNames.length} missing (${missingNames.slice(0, 4).join(", ")})`);
      }
      if (driftedNames.length > 0) {
        const preview = driftedNames.slice(0, 5).join(", ");
        const suffix = driftedNames.length > 5 ? `, +${driftedNames.length - 5} more` : "";
        parts.push(`${driftedNames.length} value drift(s) (${preview}${suffix})`);
      }

      const allDriftedItems = driftEntries.map((entry) => entry.name);
      const driftLocations = driftEntries.map((entry) => entry.location);
      const blockRange = options?.managedDocBlockRange;
      const missingSet = new Set(missingNames);
      const allMissingInsideManagedBlock =
        blockRange !== undefined &&
        driftEntries.every(
          (entry) =>
            !missingSet.has(entry.name) ||
            (entry.location.line > blockRange.startLine &&
              entry.location.line < blockRange.endLine),
        );
      const canAutoFixCompletely = allMissingInsideManagedBlock || missingNames.length === 0;
      const firstLoc = driftLocations[0];

      diagnostics.push({
        ruleId: "kanon/token-drift",
        severity: config.rules.tokenDrift,
        file: docFile,
        line: firstLoc?.line ?? 1,
        column: firstLoc?.column ?? 1,
        fingerprint: `kanon/token-drift::${docFile}`,
        message: `${totalDrifted} token(s) in ${docFile} are out of sync with ${primaryTokenFile}: ${parts.join("; ")}.`,
        items: allDriftedItems,
        locations: driftLocations,
        fix: canAutoFixCompletely
          ? {
              kind: "run-command",
              command: "kanon sync",
              summary: `Run "kanon sync" to synchronize ${docFile} against ${primaryTokenFile} and refresh .kanon/.cache/context.md.`,
            }
          : {
              kind: "refactor",
              command: "kanon sync",
              target: docFile,
              file: docFile,
              summary: `Run "kanon sync" to update drifted values, then remove or rename missing token(s) (${missingNames.slice(0, 4).join(", ")}) in ${docFile} or wrap the table in <!-- kanon:tokens:start/end --> markers.`,
            },
      });
    }
  }

  // 2. [error] Undefined CSS token references (var(--x) / Tailwind v4 <utility>-(--x))
  if (config.rules.undefinedToken !== "off" && inventory.cssEntry) {
    for (const ref of inventory.tokenReferences) {
      if (
        definedTokens.has(ref.token) ||
        isKnownExternalToken(ref.token, config.knownExternalTokens)
      ) {
        continue;
      }
      const locations: SourceLocation[] =
        ref.locations && ref.locations.length > 0
          ? ref.locations
          : ref.lines.map((line) => ({ file: ref.file, line, column: 1 }));
      const first = locations[0];
      const candidates = findNearestTokensMulti([ref.token], candidatePool, tokenCandidateCache);

      diagnostics.push({
        ruleId: "kanon/undefined-token",
        severity: config.rules.undefinedToken,
        file: ref.file,
        line: first?.line ?? ref.line,
        column: first?.column ?? ref.column ?? 1,
        ...(first?.endLine !== undefined ? { endLine: first.endLine } : {}),
        ...(first?.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
        fingerprint: `kanon/undefined-token::${ref.file}::${ref.token}`,
        message: `Referenced token "${ref.token}" (${ref.count}×) is not defined in CSS graph (entry: ${cssEntryLabel}).`,
        locations,
        fix: {
          kind: "define-token",
          target: ref.token,
          file: primaryTokenFile,
          block: primaryTokenBlock,
          candidates,
          summary:
            candidates.length > 0
              ? `Define "${ref.token}" in ${primaryTokenFile} (${primaryTokenBlock}) or replace with a defined token (closest: ${candidates.slice(0, 3).join(", ")}).`
              : `Define "${ref.token}" in ${primaryTokenFile} (${primaryTokenBlock}) or replace with a defined semantic token.`,
        },
      });
    }
  }

  // 2b. [error] Undefined Tailwind v4 theme utilities (e.g. `text-caption` with no `--text-caption` / `--color-caption`)
  if (config.rules.undefinedUtility !== "off" && inventory.undefinedUtilities) {
    for (const undef of inventory.undefinedUtilities) {
      const first = undef.locations[0];
      const lookupNeedles =
        undef.candidateTokens && undef.candidateTokens.length > 0
          ? undef.candidateTokens
          : [undef.expectedToken];
      const candidates = findNearestTokensMulti(
        lookupNeedles,
        themeCandidatePool,
        themeCandidateCache,
      );
      diagnostics.push({
        ruleId: "kanon/undefined-utility",
        severity: config.rules.undefinedUtility,
        file: undef.file,
        line: first?.line ?? undef.line,
        column: first?.column ?? undef.column ?? 1,
        ...(first?.endLine !== undefined ? { endLine: first.endLine } : {}),
        ...(first?.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
        fingerprint: `kanon/undefined-utility::${undef.file}::${undef.utility}`,
        message: `Utility "${undef.utility}" (${undef.locations.length}×) has no matching @theme token "${undef.expectedToken}" in CSS graph (entry: ${cssEntryLabel}).`,
        locations: undef.locations,
        fix: {
          kind: "define-token",
          target: undef.expectedToken,
          file: primaryTokenFile,
          block: "@theme inline",
          candidates,
          summary:
            candidates.length > 0
              ? `Define "${undef.expectedToken}" in ${primaryTokenFile} (@theme inline) or replace "${undef.utility}" with a defined theme utility (closest tokens: ${candidates.slice(0, 3).join(", ")}).`
              : `Define "${undef.expectedToken}" in ${primaryTokenFile} (@theme inline) or replace "${undef.utility}" with a defined theme utility.`,
        },
      });
    }
  }

  // 3. [warn] Unused installed UI primitives (non-destructive review hint)
  if (config.rules.unusedPrimitives !== "off") {
    for (const prim of inventory.primitives) {
      if (prim.usageCount === 0) {
        const importSource = prim.importSpecifier ?? resolvePrimitiveImportPath(prim.file, config);
        const componentName = pickPrimaryComponentExport(
          prim.exports,
          toPascalComponentName(prim.name),
        );
        const importers = prim.importers ?? [];
        const reviewSummary =
          importers.length > 0
            ? `Only imported by unused primitive(s) (${importers.slice(0, 3).join(", ")}); reuse <${componentName}> from "${importSource}" or verify external/MDX references before removing.`
            : `No importers found in scanned files; reuse <${componentName}> from "${importSource}" or verify external/MDX references before removing.`;
        diagnostics.push({
          ruleId: "kanon/unused-primitive",
          severity: config.rules.unusedPrimitives,
          file: prim.file,
          line: prim.line,
          column: prim.column ?? 1,
          fingerprint: `kanon/unused-primitive::${prim.file}::${prim.name}`,
          message: `Installed UI primitive "${prim.name}" has 0 reachable imports from scanned application code.`,
          fix: {
            kind: "review",
            target: prim.file,
            importers,
            import: {
              source: importSource,
              named: [componentName],
            },
            summary: reviewSummary,
          },
        });
      }
    }
  }

  // 4. [warn] Shadow UI (custom CSS classes or raw interactive tags bypassing installed primitives)
  if (config.rules.shadowUi !== "off") {
    for (const cls of inventory.customCssClasses) {
      if (
        !cls.matchedPrimitive ||
        cls.usageCount < 3 ||
        options?.ignoredShadowClasses?.has(cls.className)
      ) {
        continue;
      }
      const primRecord = primitiveByName.get(cls.matchedPrimitive);
      if (primRecord && primRecord.usageCount === 0) {
        const componentName = pickPrimaryComponentExport(
          primRecord.exports,
          toPascalComponentName(cls.matchedPrimitive),
        );
        const importSource =
          primRecord.importSpecifier ?? resolvePrimitiveImportPath(primRecord.file, config);
        diagnostics.push({
          ruleId: "kanon/shadow-ui",
          severity: config.rules.shadowUi,
          file: cls.file,
          line: cls.line,
          column: cls.column ?? 1,
          fingerprint: `kanon/shadow-ui::${cls.file}::.${cls.className}`,
          message: `Custom CSS class ".${cls.className}" is used ${cls.usageCount} times across ${new Set(cls.locations.map((l) => l.file)).size} file(s) while installed primitive "${cls.matchedPrimitive}" has 0 usages.`,
          locations: cls.locations,
          fix: {
            kind: "add-import-and-replace",
            target: `.${cls.className}`,
            replacement: `<${componentName}>`,
            import: {
              source: importSource,
              named: [componentName],
            },
            summary: `Replace ".${cls.className}" with <${componentName}> from "${importSource}".`,
          },
        });
      }
    }

    for (const file of inventory.files) {
      for (const [tag, count] of Object.entries(file.rawInteractiveTags)) {
        if (count > 0 && installed.has(tag)) {
          const rawOccs = file.rawInteractiveTagLocations?.[tag];
          const locations: SourceLocation[] =
            rawOccs && rawOccs.length > 0
              ? rawOccs.map((occ) => ({
                  file: occ.file,
                  line: occ.line,
                  ...(occ.column !== undefined ? { column: occ.column } : {}),
                  ...(occ.endLine !== undefined ? { endLine: occ.endLine } : {}),
                  ...(occ.endColumn !== undefined ? { endColumn: occ.endColumn } : {}),
                }))
              : (file.rawInteractiveTagLines[tag] ?? [1]).map((line) => ({
                  file: file.file,
                  line,
                  column: 1,
                }));
          const first = locations[0];

          let componentName: string;
          let importSource: string;
          if (tag === "button") {
            const hint = dominantButtonHint((rawOccs ?? []).map((o) => o.hint));
            const picked = selectButtonReplacement(hint, installed, primitiveByName, config);
            componentName = picked.componentName;
            importSource = picked.importSource;
          } else {
            const primRecord = primitiveByName.get(tag);
            componentName = pickPrimaryComponentExport(
              primRecord?.exports ?? [],
              toPascalComponentName(tag),
            );
            importSource =
              primRecord?.importSpecifier ??
              resolvePrimitiveImportPath(primRecord?.file ?? `${config.uiDir}/${tag}.tsx`, config);
          }

          diagnostics.push({
            ruleId: "kanon/shadow-ui",
            severity: config.rules.shadowUi,
            file: file.file,
            line: first?.line ?? 1,
            column: first?.column ?? 1,
            ...(first?.endLine !== undefined ? { endLine: first.endLine } : {}),
            ...(first?.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
            fingerprint: `kanon/shadow-ui::${file.file}::<${tag}>`,
            message: `Raw <${tag}> used ${count} time(s) while UI primitive "${tag}" is installed in ${config.uiDir}.`,
            locations,
            fix: {
              kind: "add-import-and-replace",
              target: `<${tag}>`,
              replacement: `<${componentName}>`,
              import: {
                source: importSource,
                named: [componentName],
              },
              summary: `Replace raw <${tag}> with <${componentName}> from "${importSource}".`,
            },
          });
        }
      }
    }
  }

  // 5. [warn] Repeated arbitrary Tailwind values — include ALL file:line:column locations for batch edits
  if (config.rules.repeatedArbitraryValues !== "off") {
    for (const arb of inventory.arbitraryValues) {
      if (arb.count >= config.rules.arbitraryValueMinCount) {
        const first = arb.locations[0];
        diagnostics.push({
          ruleId: "kanon/repeated-arbitrary-value",
          severity: config.rules.repeatedArbitraryValues,
          file: first?.file ?? arb.files[0] ?? cssEntryLabel,
          line: first?.line ?? 1,
          column: first?.column ?? 1,
          ...(first?.endLine !== undefined ? { endLine: first.endLine } : {}),
          ...(first?.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
          fingerprint: `kanon/repeated-arbitrary-value::${arb.value}`,
          message: `Arbitrary utility "${arb.value}" is repeated ${arb.count} times across ${arb.files.length} file(s).`,
          locations: arb.locations,
          fix: {
            kind: "refactor",
            target: arb.value,
            file: primaryTokenFile,
            block: "@theme",
            summary: `Add a semantic @theme token in ${primaryTokenFile} and batch-replace all ${arb.count} occurrences of "${arb.value}".`,
          },
        });
      }
    }
  }

  // 5b. [warn] Malformed inline kanon-ignore directives (grouped per file+directive for line-shift stability)
  if (config.rules.invalidIgnore !== "off" && inventory.invalidIgnores) {
    const groupedInvalid = new Map<
      string,
      {
        file: string;
        directive: string;
        reason: "missing-reason" | "missing-rule";
        locations: SourceLocation[];
      }
    >();

    for (const inv of inventory.invalidIgnores) {
      const key = `${inv.file}::${inv.directive}`;
      const loc: SourceLocation = {
        file: inv.file,
        line: inv.line,
        column: inv.column ?? 1,
        ...(inv.endLine !== undefined ? { endLine: inv.endLine } : {}),
        ...(inv.endColumn !== undefined ? { endColumn: inv.endColumn } : {}),
      };
      const existing = groupedInvalid.get(key);
      if (existing) {
        existing.locations.push(loc);
      } else {
        groupedInvalid.set(key, {
          file: inv.file,
          directive: inv.directive,
          reason: inv.reason,
          locations: [loc],
        });
      }
    }

    for (const group of groupedInvalid.values()) {
      const first = group.locations[0];
      const isMissingRule = group.reason === "missing-rule";
      const message = isMissingRule
        ? `Inline ignore directive "${group.directive}" has no valid "kanon/<rule-id>" rule name and was not applied.`
        : `Inline ignore directive "${group.directive}" is missing a mandatory "-- <reason>" and was not applied.`;
      const summary = isMissingRule
        ? `Specify a valid "kanon/<rule-id>" name before "--" (e.g. "kanon-ignore-next-line kanon/shadow-ui -- explain why").`
        : `Append " -- <reason>" to the kanon-ignore directive (e.g. "${group.directive} -- explain why").`;

      diagnostics.push({
        ruleId: "kanon/invalid-ignore",
        severity: config.rules.invalidIgnore,
        file: group.file,
        line: first?.line ?? 1,
        column: first?.column ?? 1,
        ...(first?.endLine !== undefined ? { endLine: first.endLine } : {}),
        ...(first?.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
        fingerprint: `kanon/invalid-ignore::${group.file}::${group.directive}`,
        message,
        locations: group.locations,
        fix: {
          kind: "refactor",
          target: group.directive,
          file: group.file,
          summary,
        },
      });
    }
  }

  // 6. [advisory] God View / oversized UI files (only markup/component files, never blocks CI)
  if (config.rules.godView !== "off") {
    const uiFileExt = /\.(?:tsx|jsx|astro|vue|svelte)$/;
    for (const file of inventory.files) {
      if (
        uiFileExt.test(file.file) &&
        file.lines > config.rules.godViewMaxLines &&
        !options?.ignoredGodViewFiles?.has(file.file)
      ) {
        diagnostics.push({
          ruleId: "kanon/god-view",
          severity: config.rules.godView,
          file: file.file,
          line: 1,
          column: 1,
          fingerprint: `kanon/god-view::${file.file}`,
          message: `UI file is ${file.lines} lines (max allowed: ${config.rules.godViewMaxLines}).`,
          fix: {
            kind: "refactor",
            target: file.file,
            file: file.file,
            summary: `Extract repeated sections of ${file.file} into composable domain components backed by ${config.uiDir}.`,
          },
        });
      }
    }
  }

  // 7. [advisory] State soup (strictly `>` maxUseStatePerComponent to match god-view semantics)
  if (config.rules.stateSoup !== "off") {
    for (const file of inventory.files) {
      if (
        file.useStateCount > config.rules.maxUseStatePerComponent &&
        !options?.ignoredStateSoupFiles?.has(file.file)
      ) {
        diagnostics.push({
          ruleId: "kanon/state-soup",
          severity: config.rules.stateSoup,
          file: file.file,
          line: file.firstUseStateLine ?? 1,
          column: file.firstUseStateColumn ?? 1,
          fingerprint: `kanon/state-soup::${file.file}`,
          message: `Component declares ${file.useStateCount} independent useState hooks (max allowed: ${config.rules.maxUseStatePerComponent}).`,
          fix: {
            kind: "refactor",
            target: file.file,
            file: file.file,
            summary: `Consolidate ${file.useStateCount} useState hooks in ${file.file} into a discriminated view state union (idle | loading | empty | error | ready).`,
          },
        });
      }
    }
  }

  diagnostics.push(...evaluateV2Rules(inventory, config, primitiveByName, options?.v2Context));

  return diagnostics;
}
