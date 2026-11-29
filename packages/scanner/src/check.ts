import type { Diagnostic, Inventory, KanonConfig, SourceLocation } from "@kanon/core";

const SHADOW_PRIMITIVE_PATTERNS: ReadonlyArray<{ primitive: string; pattern: RegExp }> = [
  { primitive: "card", pattern: /(?:^|-)(?:panel|card)(?:-|$)/ },
  { primitive: "table", pattern: /(?:^|-)table(?:-|$)/ },
  { primitive: "button", pattern: /(?:^|-)(?:btn|button)(?:-|$)/ },
  { primitive: "badge", pattern: /(?:^|-)(?:badge|pill|chip)(?:-|$)/ },
  { primitive: "tabs", pattern: /(?:^|-)tabs?(?:-|$)/ },
];

const BUILTIN_EXTERNAL_TOKEN_PREFIXES = [
  "--tw-",
  "--radix-",
  "--anchor-",
  "--available-",
  "--transform-origin",
  "--toast-",
  "--accordion-",
  "--collapsible-",
  "--navigation-menu-",
  "--popover-",
  "--tooltip-",
  "--dialog-",
  "--drawer-",
  "--menu-",
  "--select-",
  "--scroll-area-",
  "--number-flow-",
];

const BUILTIN_EXTERNAL_TOKENS = new Set([
  "--color-black",
  "--color-white",
  "--spacing",
  "--default-font-family",
  "--default-mono-font-family",
]);

function toPascalComponentName(primitiveName: string): string {
  return primitiveName
    .split("-")
    .map((part) => (part[0] ? `${part[0].toUpperCase()}${part.slice(1)}` : ""))
    .join("");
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

export interface EvaluateOptions {
  /** Superset of tokens declared in CSS and inline assignments across the repository. */
  definedTokens: ReadonlySet<string>;
  /** Line range of managed `<!-- kanon:tokens:start/end -->` block in config.designDoc, if present. */
  managedDocBlockRange?: { startLine: number; endLine: number };
  /** Custom CSS classes explicitly suppressed via inline `kanon-ignore kanon/shadow-ui`. */
  ignoredShadowClasses?: ReadonlySet<string>;
  /** Files explicitly suppressed for `kanon/god-view` at line 1. */
  ignoredGodViewFiles?: ReadonlySet<string>;
  /** Files explicitly suppressed for `kanon/state-soup` at first useState line. */
  ignoredStateSoupFiles?: ReadonlySet<string>;
}

/**
 * Evaluates deterministic Kanon production UI rules against a repository inventory.
 *
 * Every diagnostic carries:
 * - exact 1-based `file:line`
 * - stable `fingerprint` for baseline freezing
 * - full `locations` when spanning multiple sites
 * - structured `fix` action for AI agents
 */
export function evaluateRules(
  inventory: Inventory,
  config: KanonConfig,
  options?: EvaluateOptions,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const installed = new Set(inventory.primitives.map((p) => p.name));
  const definedTokens = options?.definedTokens ?? new Set(inventory.cssTokens.map((t) => t.name));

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
          location: { file: docToken.file, line: docToken.line },
        });
      } else if (
        docToken.lightValue &&
        cssToken.lightValue &&
        docToken.lightValue !== cssToken.lightValue
      ) {
        driftedNames.push(docToken.name);
        driftEntries.push({
          name: docToken.name,
          location: { file: docToken.file, line: docToken.line },
        });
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

      // Keep `items` and `locations` strictly 1-to-1 aligned so watermark baseline regression points to exact new lines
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
      const cssLabel = inventory.cssEntry ?? config.cssEntry;

      diagnostics.push({
        ruleId: "kanon/token-drift",
        severity: config.rules.tokenDrift,
        file: docFile,
        line: driftLocations[0]?.line ?? 1,
        fingerprint: `kanon/token-drift::${docFile}`,
        message: `${totalDrifted} token(s) in ${docFile} are out of sync with ${cssLabel}: ${parts.join("; ")}.`,
        items: allDriftedItems,
        locations: driftLocations,
        fix: canAutoFixCompletely
          ? {
              kind: "command",
              command: "kanon sync",
              summary: `Run "kanon sync" to synchronize ${docFile} against ${cssLabel} and refresh .kanon/.cache/context.md.`,
            }
          : {
              kind: "refactor",
              command: "kanon sync",
              summary: `Run "kanon sync" to update drifted values, then remove or rename missing token(s) (${missingNames.slice(0, 4).join(", ")}) in ${docFile} or wrap the table in <!-- kanon:tokens:start/end --> markers.`,
            },
        suggestion: canAutoFixCompletely
          ? `Run "kanon sync" to update ${docFile} directly from ${cssLabel}.`
          : `Run "kanon sync" for value drifts and remove/rename missing token row(s) in ${docFile}.`,
      });
    }
  }

  // 2. [error] Undefined CSS token references (var(--x) / Tailwind v4 bg-(--x))
  if (config.rules.undefinedToken !== "off" && inventory.cssEntry) {
    for (const ref of inventory.tokenReferences) {
      if (
        definedTokens.has(ref.token) ||
        isKnownExternalToken(ref.token, config.knownExternalTokens)
      ) {
        continue;
      }
      const locations: SourceLocation[] = ref.lines.map((line) => ({ file: ref.file, line }));
      diagnostics.push({
        ruleId: "kanon/undefined-token",
        severity: config.rules.undefinedToken,
        file: ref.file,
        line: ref.line,
        fingerprint: `kanon/undefined-token::${ref.file}::${ref.token}`,
        message: `Referenced token "${ref.token}" (${ref.count}×) is not defined in ${inventory.cssEntry}.`,
        locations,
        fix: {
          kind: "replace",
          target: ref.token,
          summary: `Define "${ref.token}" in ${inventory.cssEntry} or replace with a defined semantic token.`,
        },
        suggestion: `Define "${ref.token}" in ${inventory.cssEntry} or replace with an existing semantic token.`,
      });
    }
  }

  // 3. [warn] Unused installed UI primitives
  if (config.rules.unusedPrimitives !== "off") {
    for (const prim of inventory.primitives) {
      if (prim.usageCount === 0) {
        diagnostics.push({
          ruleId: "kanon/unused-primitive",
          severity: config.rules.unusedPrimitives,
          file: prim.file,
          line: prim.line,
          fingerprint: `kanon/unused-primitive::${prim.file}::${prim.name}`,
          message: `Installed UI primitive "${prim.name}" has 0 imports across scanned application code.`,
          fix: {
            kind: "refactor",
            target: prim.file,
            summary: `Import <${toPascalComponentName(prim.name)}> from "${prim.file}" or delete the unused primitive.`,
          },
          suggestion: `Either reuse "${prim.name}" instead of bespoke markup/CSS or remove the unused primitive.`,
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
      const primRecord = inventory.primitives.find((p) => p.name === cls.matchedPrimitive);
      if (primRecord && primRecord.usageCount === 0) {
        const componentName = toPascalComponentName(cls.matchedPrimitive);
        diagnostics.push({
          ruleId: "kanon/shadow-ui",
          severity: config.rules.shadowUi,
          file: cls.file,
          line: cls.line,
          fingerprint: `kanon/shadow-ui::${cls.file}::.${cls.className}`,
          message: `Custom CSS class ".${cls.className}" is used ${cls.usageCount} times across ${new Set(cls.locations.map((l) => l.file)).size} file(s) while installed primitive "${cls.matchedPrimitive}" has 0 usages.`,
          locations: cls.locations,
          fix: {
            kind: "replace",
            target: `.${cls.className}`,
            replacement: `<${componentName}>`,
            summary: `Replace ".${cls.className}" with <${componentName}> from "${primRecord.file}".`,
          },
          suggestion: `Replace ".${cls.className}" with <${componentName}> variants from "${primRecord.file}".`,
        });
      }
    }

    for (const file of inventory.files) {
      for (const [tag, count] of Object.entries(file.rawInteractiveTags)) {
        if (count > 0 && installed.has(tag)) {
          const tagLines = file.rawInteractiveTagLines[tag] ?? [1];
          const componentName = toPascalComponentName(tag);
          diagnostics.push({
            ruleId: "kanon/shadow-ui",
            severity: config.rules.shadowUi,
            file: file.file,
            line: tagLines[0] ?? 1,
            fingerprint: `kanon/shadow-ui::${file.file}::<${tag}>`,
            message: `Raw <${tag}> used ${count} time(s) while UI primitive "${tag}" is installed in ${config.uiDir}.`,
            locations: tagLines.map((line) => ({ file: file.file, line })),
            fix: {
              kind: "replace",
              target: `<${tag}>`,
              replacement: `<${componentName}>`,
              summary: `Replace raw <${tag}> with <${componentName}> from "${config.uiDir}/${tag}".`,
            },
            suggestion: `Replace raw <${tag}> with <${componentName}> from ${config.uiDir}/${tag}.`,
          });
        }
      }
    }
  }

  // 5. [warn] Repeated arbitrary Tailwind values — include ALL file:line locations for batch edits
  if (config.rules.repeatedArbitraryValues !== "off") {
    for (const arb of inventory.arbitraryValues) {
      if (arb.count >= config.rules.arbitraryValueMinCount) {
        const first = arb.locations[0];
        diagnostics.push({
          ruleId: "kanon/repeated-arbitrary-value",
          severity: config.rules.repeatedArbitraryValues,
          file: first?.file ?? arb.files[0] ?? config.cssEntry,
          line: first?.line ?? 1,
          fingerprint: `kanon/repeated-arbitrary-value::${arb.value}`,
          message: `Arbitrary utility "${arb.value}" is repeated ${arb.count} times across ${arb.files.length} file(s).`,
          locations: arb.locations,
          fix: {
            kind: "replace",
            target: arb.value,
            replacement: "@theme semantic token",
            summary: `Add a semantic @theme token in ${inventory.cssEntry ?? config.cssEntry} and batch-replace all ${arb.count} occurrences of "${arb.value}".`,
          },
          suggestion: `Promote "${arb.value}" to a semantic @theme token and replace all ${arb.locations.length} listed locations.`,
        });
      }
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
          fingerprint: `kanon/god-view::${file.file}`,
          message: `UI file is ${file.lines} lines (threshold: ${config.rules.godViewMaxLines}).`,
          fix: {
            kind: "refactor",
            target: file.file,
            summary: `Extract repeated sections of ${file.file} into composable domain components backed by ${config.uiDir}.`,
          },
          suggestion: `Split repeated sections into composable domain components backed by ${config.uiDir}.`,
        });
      }
    }
  }

  // 7. [advisory] State soup (scattered useState hooks without explicit state modeling)
  if (config.rules.stateSoup !== "off") {
    for (const file of inventory.files) {
      if (
        file.useStateCount >= config.rules.maxUseStatePerComponent &&
        !options?.ignoredStateSoupFiles?.has(file.file)
      ) {
        diagnostics.push({
          ruleId: "kanon/state-soup",
          severity: config.rules.stateSoup,
          file: file.file,
          line: file.firstUseStateLine ?? 1,
          fingerprint: `kanon/state-soup::${file.file}`,
          message: `Component declares ${file.useStateCount} independent useState hooks (threshold: ${config.rules.maxUseStatePerComponent}).`,
          fix: {
            kind: "refactor",
            target: file.file,
            summary: `Consolidate ${file.useStateCount} useState hooks in ${file.file} into a discriminated view state union (idle | loading | empty | error | ready).`,
          },
          suggestion: `Model view transitions with a discriminated state union (idle | loading | empty | error | ready).`,
        });
      }
    }
  }

  return diagnostics;
}
