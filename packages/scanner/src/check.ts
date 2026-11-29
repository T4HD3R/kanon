import type { Diagnostic, Inventory, KanonConfig } from "@kanon/core";

const SHADOW_PRIMITIVE_PATTERNS: ReadonlyArray<{ primitive: string; pattern: RegExp }> = [
  { primitive: "card", pattern: /(?:^|-)(?:panel|card)(?:-|$)/ },
  { primitive: "table", pattern: /(?:^|-)table(?:-|$)/ },
  { primitive: "button", pattern: /(?:^|-)(?:btn|button)(?:-|$)/ },
  { primitive: "badge", pattern: /(?:^|-)(?:badge|pill|chip)(?:-|$)/ },
  { primitive: "tabs", pattern: /(?:^|-)tabs?(?:-|$)/ },
];

/**
 * Built-in Tailwind v4 & headless UI (Base UI / Radix UI) runtime CSS custom properties
 * that are intentionally not declared inside user-authored CSS files.
 */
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
}

/**
 * Evaluates deterministic Kanon production UI rules against a repository inventory.
 *
 * Default severity philosophy:
 * - error:    Provable objective facts (token-drift, undefined-token)
 * - warn:     High-signal governance smells with valid exceptions (shadow-ui, unused-primitive, repeated-arbitrary-value)
 * - advisory: Heuristic guidance for AI agents & reports; never fails CI (god-view, state-soup)
 */
export function evaluateRules(
  inventory: Inventory,
  config: KanonConfig,
  options?: EvaluateOptions,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const installed = new Set(inventory.primitives.map((p) => p.name));
  const definedTokens = options?.definedTokens ?? new Set(inventory.cssTokens.map((t) => t.name));

  // 1. [error] Doc-to-code token drift
  if (config.rules.tokenDrift !== "off" && inventory.docTokens.length > 0) {
    const cssTokenByName = new Map(inventory.cssTokens.map((t) => [t.name, t]));
    for (const docToken of inventory.docTokens) {
      const cssToken = cssTokenByName.get(docToken.name);
      if (!cssToken) {
        diagnostics.push({
          ruleId: "kanon/token-drift",
          severity: config.rules.tokenDrift,
          file: docToken.file,
          fingerprint: `kanon/token-drift::${docToken.file}::${docToken.name}`,
          message: `Token "${docToken.name}" is documented in ${docToken.file} but missing from ${inventory.cssEntry ?? config.cssEntry}.`,
          suggestion: `Align ${docToken.file} with ${inventory.cssEntry ?? config.cssEntry} or derive docs via "kanon scan --write".`,
        });
      } else if (
        docToken.lightValue &&
        cssToken.lightValue &&
        docToken.lightValue !== cssToken.lightValue
      ) {
        diagnostics.push({
          ruleId: "kanon/token-drift",
          severity: config.rules.tokenDrift,
          file: docToken.file,
          fingerprint: `kanon/token-drift::${docToken.file}::${docToken.name}`,
          message: `Token "${docToken.name}" drifted: ${docToken.file} has "${docToken.lightValue}", CSS defines "${cssToken.lightValue}".`,
          suggestion: `Keep CSS/tokens.json as the single source of truth instead of hand-editing Markdown token tables.`,
        });
      }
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
      diagnostics.push({
        ruleId: "kanon/undefined-token",
        severity: config.rules.undefinedToken,
        file: ref.file,
        fingerprint: `kanon/undefined-token::${ref.file}::${ref.token}`,
        message: `Referenced token "${ref.token}" (${ref.count}×) is not defined in ${inventory.cssEntry}.`,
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
          fingerprint: `kanon/unused-primitive::${prim.file}::${prim.name}`,
          message: `Installed UI primitive "${prim.name}" has 0 imports across scanned application code.`,
          suggestion: `Either reuse "${prim.name}" instead of bespoke markup/CSS or remove the unused primitive.`,
        });
      }
    }
  }

  // 4. [warn] Shadow UI (custom CSS classes or raw interactive tags bypassing installed primitives)
  if (config.rules.shadowUi !== "off") {
    for (const cls of inventory.customCssClasses) {
      if (!cls.matchedPrimitive || cls.usageCount < 3) {
        continue;
      }
      const primRecord = inventory.primitives.find((p) => p.name === cls.matchedPrimitive);
      if (primRecord && primRecord.usageCount === 0) {
        diagnostics.push({
          ruleId: "kanon/shadow-ui",
          severity: config.rules.shadowUi,
          file: cls.file,
          fingerprint: `kanon/shadow-ui::${cls.file}::.${cls.className}`,
          message: `Custom CSS class ".${cls.className}" is used ${cls.usageCount} times while installed primitive "${cls.matchedPrimitive}" has 0 usages.`,
          suggestion: `Consolidate ".${cls.className}" onto "${primRecord.file}" variants so styling stays governed by the design system.`,
        });
      }
    }

    for (const file of inventory.files) {
      for (const [tag, count] of Object.entries(file.rawInteractiveTags)) {
        if (count > 0 && installed.has(tag)) {
          diagnostics.push({
            ruleId: "kanon/shadow-ui",
            severity: config.rules.shadowUi,
            file: file.file,
            fingerprint: `kanon/shadow-ui::${file.file}::<${tag}>`,
            message: `Raw <${tag}> used ${count} time(s) while UI primitive "${tag}" is installed in ${config.uiDir}.`,
            suggestion: `Replace raw <${tag}> with the governed primitive from ${config.uiDir}/${tag}.`,
          });
        }
      }
    }
  }

  // 5. [warn] Repeated arbitrary Tailwind values that should be promoted to @theme tokens
  if (config.rules.repeatedArbitraryValues !== "off") {
    for (const arb of inventory.arbitraryValues) {
      if (arb.count >= config.rules.arbitraryValueMinCount) {
        diagnostics.push({
          ruleId: "kanon/repeated-arbitrary-value",
          severity: config.rules.repeatedArbitraryValues,
          file: arb.files[0] ?? config.cssEntry,
          fingerprint: `kanon/repeated-arbitrary-value::${arb.value}`,
          message: `Arbitrary utility "${arb.value}" is repeated ${arb.count} times across ${arb.files.length} file(s).`,
          suggestion: `Promote "${arb.value}" to a semantic @theme token or reusable component variant.`,
        });
      }
    }
  }

  // 6. [advisory] God View / oversized UI files (only markup/component files, never blocks CI by default)
  if (config.rules.godView !== "off") {
    const uiFileExt = /\.(?:tsx|jsx|astro|vue|svelte)$/;
    for (const file of inventory.files) {
      if (uiFileExt.test(file.file) && file.lines > config.rules.godViewMaxLines) {
        diagnostics.push({
          ruleId: "kanon/god-view",
          severity: config.rules.godView,
          file: file.file,
          fingerprint: `kanon/god-view::${file.file}`,
          message: `UI file is ${file.lines} lines (threshold: ${config.rules.godViewMaxLines}).`,
          suggestion: `Split repeated sections into composable domain components backed by ${config.uiDir}.`,
        });
      }
    }
  }

  // 7. [advisory] State soup (scattered useState hooks without explicit state modeling)
  if (config.rules.stateSoup !== "off") {
    for (const file of inventory.files) {
      if (file.useStateCount >= config.rules.maxUseStatePerComponent) {
        diagnostics.push({
          ruleId: "kanon/state-soup",
          severity: config.rules.stateSoup,
          file: file.file,
          fingerprint: `kanon/state-soup::${file.file}`,
          message: `Component declares ${file.useStateCount} independent useState hooks (threshold: ${config.rules.maxUseStatePerComponent}).`,
          suggestion: `Model view transitions with a discriminated state union (idle | loading | empty | error | ready) and bind shared state primitives.`,
        });
      }
    }
  }

  return diagnostics;
}
