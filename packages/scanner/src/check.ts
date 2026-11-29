import type { Diagnostic, Inventory, KanonConfig } from "@kanon/core";

const SHADOW_PRIMITIVE_PATTERNS: ReadonlyArray<{ primitive: string; pattern: RegExp }> = [
  { primitive: "card", pattern: /(?:^|-)(?:panel|card)(?:-|$)/ },
  { primitive: "table", pattern: /(?:^|-)table(?:-|$)/ },
  { primitive: "button", pattern: /(?:^|-)(?:btn|button)(?:-|$)/ },
  { primitive: "badge", pattern: /(?:^|-)(?:badge|pill|chip)(?:-|$)/ },
  { primitive: "tabs", pattern: /(?:^|-)tabs?(?:-|$)/ },
];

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

/**
 * Evaluates deterministic Kanon production UI rules against a repository inventory.
 */
export function evaluateRules(inventory: Inventory, config: KanonConfig): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const installed = new Set(inventory.primitives.map((p) => p.name));

  // 1. Doc-to-code token drift
  if (config.rules.tokenDrift !== "off" && inventory.docTokens.length > 0) {
    const cssTokenByName = new Map(inventory.cssTokens.map((t) => [t.name, t]));
    for (const docToken of inventory.docTokens) {
      const cssToken = cssTokenByName.get(docToken.name);
      if (!cssToken) {
        diagnostics.push({
          ruleId: "kanon/token-drift",
          severity: config.rules.tokenDrift,
          file: docToken.file,
          message: `Token "${docToken.name}" is documented in ${docToken.file} but missing from ${inventory.cssEntry ?? config.cssEntry}.`,
          suggestion: `Align ${docToken.file} with ${inventory.cssEntry ?? config.cssEntry} or generate context via "kanon scan".`,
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
          message: `Token "${docToken.name}" drifted: ${docToken.file} has "${docToken.lightValue}", CSS defines "${cssToken.lightValue}".`,
          suggestion: `Keep CSS/tokens.json as the single source of truth and derive docs instead of hand-editing values.`,
        });
      }
    }
  }

  // 2. Unused installed UI primitives
  if (config.rules.unusedPrimitives !== "off") {
    for (const prim of inventory.primitives) {
      if (prim.usageCount === 0) {
        diagnostics.push({
          ruleId: "kanon/unused-primitive",
          severity: config.rules.unusedPrimitives,
          file: prim.file,
          message: `Installed UI primitive "${prim.name}" has 0 imports across scanned application code.`,
          suggestion: `Either reuse "${prim.name}" instead of bespoke markup/CSS or remove the unused primitive.`,
        });
      }
    }
  }

  // 3. Shadow UI (custom CSS classes or raw interactive tags bypassing installed primitives)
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
            message: `Raw <${tag}> used ${count} time(s) while UI primitive "${tag}" is installed in ${config.uiDir}.`,
            suggestion: `Replace raw <${tag}> with the governed primitive from ${config.uiDir}/${tag}.`,
          });
        }
      }
    }
  }

  // 4. Repeated arbitrary Tailwind values that should be promoted to @theme tokens
  if (config.rules.repeatedArbitraryValues !== "off") {
    for (const arb of inventory.arbitraryValues) {
      if (arb.count >= config.rules.arbitraryValueMinCount) {
        diagnostics.push({
          ruleId: "kanon/repeated-arbitrary-value",
          severity: config.rules.repeatedArbitraryValues,
          file: arb.files[0] ?? config.cssEntry,
          message: `Arbitrary utility "${arb.value}" is repeated ${arb.count} times across ${arb.files.length} file(s).`,
          suggestion: `Promote "${arb.value}" to a semantic @theme token or reusable component variant.`,
        });
      }
    }
  }

  // 5. God View / oversized UI files (only markup/component files, not backend .ts modules)
  const uiFileExt = /\.(?:tsx|jsx|astro|vue|svelte)$/;
  for (const file of inventory.files) {
    if (uiFileExt.test(file.file) && file.lines > config.rules.godViewMaxLines) {
      diagnostics.push({
        ruleId: "kanon/god-view",
        severity: "warn",
        file: file.file,
        message: `UI file is ${file.lines} lines (threshold: ${config.rules.godViewMaxLines}).`,
        suggestion: `Split repeated sections into composable domain components backed by ${config.uiDir}.`,
      });
    }
  }

  // 6. State soup (scattered useState hooks without explicit state modeling)
  if (config.rules.missingStateMatrix !== "off") {
    for (const file of inventory.files) {
      if (file.useStateCount >= config.rules.maxUseStatePerComponent) {
        diagnostics.push({
          ruleId: "kanon/state-soup",
          severity: config.rules.missingStateMatrix,
          file: file.file,
          message: `Component declares ${file.useStateCount} independent useState hooks (threshold: ${config.rules.maxUseStatePerComponent}).`,
          suggestion: `Model view transitions with a discriminated state union (idle | loading | empty | error | ready) and bind shared state primitives.`,
        });
      }
    }
  }

  return diagnostics;
}
