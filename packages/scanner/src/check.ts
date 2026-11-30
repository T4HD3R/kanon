import {
  type Diagnostic,
  type Inventory,
  KANON_PATHS,
  type KanonConfig,
  type SourceLocation,
} from "@kanon-ui/core";

const SHADOW_PRIMITIVE_PATTERNS: ReadonlyArray<{ primitive: string; pattern: RegExp }> = [
  { primitive: "card", pattern: /(?:^|-)(?:panel|card)(?:-|$)/ },
  { primitive: "table", pattern: /(?:^|-)table(?:-|$)/ },
  { primitive: "button", pattern: /(?:^|-)(?:btn|button)(?:-|$)/ },
  { primitive: "badge", pattern: /(?:^|-)(?:badge|pill|chip)(?:-|$)/ },
  { primitive: "tabs", pattern: /(?:^|-)tabs?(?:-|$)/ },
];

// Headless UI / Radix / Base UI / Floating UI / Vaul / cmdk runtime CSS variable prefixes.
// Deliberately excludes semantic design-token prefixes (`--color-`, `--text-`, `--radius-`,
// `--font-`, `--shadow-`) so hallucinated tokens like `--text-accent-muted` are always caught.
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
  "--vaul-",
  "--cmdk-",
];

// Exact finite set of Tailwind CSS v4 default `@theme` tokens (from `tailwindcss/theme.css`)
// plus verified Base UI / headless runtime custom properties.
const BUILTIN_TAILWIND_TEXT_SIZES = [
  "xs",
  "sm",
  "base",
  "lg",
  "xl",
  "2xl",
  "3xl",
  "4xl",
  "5xl",
  "6xl",
  "7xl",
  "8xl",
  "9xl",
];

const BUILTIN_EXTERNAL_TOKENS = new Set([
  "--color-black",
  "--color-white",
  "--spacing",
  // Tailwind v4 default font families & feature settings
  "--font-sans",
  "--font-serif",
  "--font-mono",
  "--default-font-family",
  "--default-mono-font-family",
  "--default-font-feature-settings",
  "--default-font-variation-settings",
  "--default-mono-font-feature-settings",
  "--default-mono-font-variation-settings",
  // Tailwind v4 default text size & line-height scale
  ...BUILTIN_TAILWIND_TEXT_SIZES.flatMap((sz) => [`--text-${sz}`, `--text-${sz}--line-height`]),
  // Tailwind v4 default font weights
  "--font-weight-thin",
  "--font-weight-extralight",
  "--font-weight-light",
  "--font-weight-normal",
  "--font-weight-medium",
  "--font-weight-semibold",
  "--font-weight-bold",
  "--font-weight-extrabold",
  "--font-weight-black",
  // Tailwind v4 default tracking & leading
  "--tracking-tighter",
  "--tracking-tight",
  "--tracking-normal",
  "--tracking-wide",
  "--tracking-wider",
  "--tracking-widest",
  "--leading-tight",
  "--leading-snug",
  "--leading-normal",
  "--leading-relaxed",
  "--leading-loose",
  // Tailwind v4 default radii
  "--radius-xs",
  "--radius-sm",
  "--radius-md",
  "--radius-lg",
  "--radius-xl",
  "--radius-2xl",
  "--radius-3xl",
  "--radius-4xl",
  // Tailwind v4 default shadows & blur
  "--shadow-2xs",
  "--shadow-xs",
  "--shadow-sm",
  "--shadow-md",
  "--shadow-lg",
  "--shadow-xl",
  "--shadow-2xl",
  "--inset-shadow-2xs",
  "--inset-shadow-xs",
  "--inset-shadow-sm",
  "--drop-shadow-xs",
  "--drop-shadow-sm",
  "--drop-shadow-md",
  "--drop-shadow-lg",
  "--drop-shadow-xl",
  "--drop-shadow-2xl",
  "--blur-xs",
  "--blur-sm",
  "--blur-md",
  "--blur-lg",
  "--blur-xl",
  "--blur-2xl",
  "--blur-3xl",
  // Tailwind v4 default easing, animation, aspect, breakpoints, containers, perspective
  "--ease-in",
  "--ease-out",
  "--ease-in-out",
  "--ease-initial",
  "--animate-spin",
  "--animate-ping",
  "--animate-pulse",
  "--animate-bounce",
  "--aspect-video",
  "--breakpoint-sm",
  "--breakpoint-md",
  "--breakpoint-lg",
  "--breakpoint-xl",
  "--breakpoint-2xl",
  "--container-3xs",
  "--container-2xs",
  "--container-xs",
  "--container-sm",
  "--container-md",
  "--container-lg",
  "--container-xl",
  "--container-2xl",
  "--container-3xl",
  "--container-4xl",
  "--container-5xl",
  "--container-6xl",
  "--container-7xl",
  "--perspective-dramatic",
  "--perspective-near",
  "--perspective-normal",
  "--perspective-midrange",
  "--perspective-distant",
  // Base UI runtime CSS variables
  "--nested-dialogs",
  "--nested-drawers",
  "--backdrop-opacity",
  "--footer-height",
  "--header-height",
]);

const BUILTIN_TAILWIND_DEFAULT_PALETTE_REGEX =
  /^--color-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|100|200|300|400|500|600|700|800|900|950)$/;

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
  if (BUILTIN_EXTERNAL_TOKENS.has(token) || BUILTIN_TAILWIND_DEFAULT_PALETTE_REGEX.test(token)) {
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

export interface BrokenAssetFinding {
  id: string;
  path: string;
  reason: string;
}

export interface EvaluateOptions {
  /** Superset of tokens declared in CSS and inline assignments across the repository. */
  definedTokens: ReadonlySet<string>;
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

  // 0a. [error] Configured CSS token entry missing on disk (prevents silent false-green undefined-token skip)
  if (config.rules.missingCssEntry !== "off" && options?.expectCssEntry && !inventory.cssEntry) {
    diagnostics.push({
      ruleId: "kanon/missing-css-entry",
      severity: config.rules.missingCssEntry,
      file: config.cssEntry,
      line: 1,
      fingerprint: `kanon/missing-css-entry::${config.cssEntry}`,
      message: `Configured CSS entry "${config.cssEntry}" was not found on disk; token verification cannot run.`,
      fix: {
        kind: "refactor",
        target: config.cssEntry,
        summary: `Update "cssEntry" in ${KANON_PATHS.config} (or tailwind.css in components.json) to point to your real Tailwind CSS entry file.`,
      },
      suggestion: `Fix "cssEntry" in ${KANON_PATHS.config} so Kanon can verify CSS custom properties.`,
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
        fingerprint: `kanon/broken-asset::${asset.id}::${asset.path}`,
        message: `Asset "${asset.id}" (${asset.path}) in ${KANON_PATHS.assets} is invalid: ${asset.reason}.`,
        fix: {
          kind: "refactor",
          target: asset.path,
          summary: `Restore "${asset.path}" or remove stale entry "${asset.id}" from ${KANON_PATHS.assets}.`,
        },
        suggestion: `Ensure "${asset.path}" exists inside the repository or update ${KANON_PATHS.assets}.`,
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
          location: { file: docToken.file, line: docToken.line },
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
            location: { file: docToken.file, line: docToken.line },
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

  // 7. [advisory] State soup (scattered useState hooks inside a single React component)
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
