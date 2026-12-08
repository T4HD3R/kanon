import { getShellTemplateForSurface, type ShellTamperViolation } from "@kanon-ui/compiler";
import {
  type CanonManifest,
  type Diagnostic,
  type Inventory,
  type KanonConfig,
  type LockedShellEntry,
  normalizeSurfaceArchetype,
  type PrimitiveRecord,
  type SourceLocation,
} from "@kanon-ui/core";
import { classifyTokenGroup, resolvePrimitiveImportPath } from "./context-renderer.js";

export interface V2EvaluateContext {
  activeCanon?: CanonManifest | undefined;
  lockedShells?: readonly LockedShellEntry[] | undefined;
  shellViolations?: readonly ShellTamperViolation[] | undefined;
}

function isLightCssColorLiteral(raw: string | undefined): boolean {
  if (!raw) {
    return false;
  }
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.startsWith("light-dark(") || trimmed.startsWith("var(")) {
    return false;
  }
  const oklchMatch = /^oklch\(\s*([0-9.]+)(%?)/.exec(trimmed);
  if (oklchMatch?.[1]) {
    const num = Number(oklchMatch[1]);
    const lightness = oklchMatch[2] === "%" ? num / 100 : num;
    return lightness > 0.78;
  }
  const oklabMatch = /^oklab\(\s*([0-9.]+)(%?)/.exec(trimmed);
  if (oklabMatch?.[1]) {
    const num = Number(oklabMatch[1]);
    const lightness = oklabMatch[2] === "%" ? num / 100 : num;
    return lightness > 0.78;
  }
  const hslMatch =
    /^(?:(?:hsl|hsla)\(\s*)?[\d.]+(?:deg|turn|rad)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/.exec(trimmed);
  if (hslMatch?.[1] !== undefined && hslMatch[2] !== undefined) {
    const sat = Number(hslMatch[1]);
    const light = Number(hslMatch[2]);
    // Avoid flagging vivid bright yellow/amber accents (sat > 55%) as un-inverted light surfaces
    return light > 78 && sat <= 55;
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(trimmed);
  if (rgbMatch?.[1] !== undefined && rgbMatch[2] !== undefined && rgbMatch[3] !== undefined) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    return luma > 0.78;
  }
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})\b/.exec(trimmed);
  if (hexMatch?.[1]) {
    const hex = hexMatch[1];
    const r =
      hex.length <= 4
        ? Number.parseInt(`${hex[0]}${hex[0]}`, 16)
        : Number.parseInt(hex.slice(0, 2), 16);
    const g =
      hex.length <= 4
        ? Number.parseInt(`${hex[1]}${hex[1]}`, 16)
        : Number.parseInt(hex.slice(2, 4), 16);
    const b =
      hex.length <= 4
        ? Number.parseInt(`${hex[2]}${hex[2]}`, 16)
        : Number.parseInt(hex.slice(4, 6), 16);
    const avg = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    // Avoid flagging vivid yellow accents like #fde047 as surface tokens
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    return avg > 0.78 && spread < 120;
  }
  return trimmed === "white";
}

function isMarketingOptOutPath(relFile: string): boolean {
  return /(?:^|\/)(?:marketing|landing|\(marketing\)|blog)(?:\/|$)/i.test(relFile);
}

function resolveShellImportSpecifier(
  shellFile: string,
  config: Pick<KanonConfig, "shellDir" | "uiImportAliases">,
): string {
  const norm = shellFile.replace(/\\/g, "/").replace(/\.(?:tsx|ts|jsx|js)$/, "");
  const firstUiAlias = config.uiImportAliases[0];
  if (firstUiAlias?.startsWith("@/")) {
    const withoutSrc = norm.replace(/^src\//, "");
    return `@/${withoutSrc}`;
  }
  return norm;
}

function toFindingLocation(
  file: string,
  f: Pick<SourceLocation, "line" | "column" | "endLine" | "endColumn">,
): SourceLocation {
  const loc: SourceLocation = {
    file,
    line: f.line,
    column: f.column ?? 1,
  };
  if (f.endLine !== undefined) {
    loc.endLine = f.endLine;
  }
  if (f.endColumn !== undefined) {
    loc.endColumn = f.endColumn;
  }
  return loc;
}

/**
 * Evaluates all 11 Kanon 2.0 Surface Topology & Anti-Slop Aesthetic Physics rules
 * plus raw modal overlay detection for `kanon/shadow-ui`.
 */
export function evaluateV2Rules(
  inventory: Inventory,
  config: KanonConfig,
  primitiveByName: ReadonlyMap<string, PrimitiveRecord>,
  v2Ctx?: V2EvaluateContext,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const surface = normalizeSurfaceArchetype(config.surface);
  const isAppSurface =
    surface === "desktop-app" || surface === "dense-workspace" || surface === "mobile-app";
  const activeLockedShells = (v2Ctx?.lockedShells ?? []).filter((s) => !s.unlockedByHuman);
  const matchingLockedShell =
    activeLockedShells.find((s) => s.surface === surface) ?? activeLockedShells[0];
  const shellTemplate = getShellTemplateForSurface(surface);
  const cssEntryLabel = inventory.cssEntry ?? config.cssEntry;
  const primaryTokenFile = inventory.primaryTokenFile ?? cssEntryLabel;
  const maxSizesAllowed = v2Ctx?.activeCanon?.typography.maxSizesPerComponent ?? 4;

  // Raw Modal Overlay bypass (`kanon/shadow-ui` v2)
  if (config.rules.shadowUi !== "off") {
    const dialogPrim =
      primitiveByName.get("dialog") ??
      primitiveByName.get("sheet") ??
      primitiveByName.get("alert-dialog");
    if (dialogPrim) {
      const compName =
        dialogPrim.exports.find((e) => e === "Dialog" || e === "Sheet" || e === "AlertDialog") ??
        dialogPrim.exports[0] ??
        "Dialog";
      const importSource =
        dialogPrim.importSpecifier ?? resolvePrimitiveImportPath(dialogPrim.file, config);
      for (const file of inventory.files) {
        const overlays = file.rawOverlayLocations;
        if (!overlays || overlays.length === 0) {
          continue;
        }
        const first = overlays[0];
        diagnostics.push({
          ruleId: "kanon/shadow-ui",
          severity: config.rules.shadowUi,
          file: file.file,
          line: first?.line ?? 1,
          column: first?.column ?? 1,
          ...(first?.endLine !== undefined ? { endLine: first.endLine } : {}),
          ...(first?.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
          fingerprint: `kanon/shadow-ui::${file.file}::raw-modal-overlay`,
          message: `Hand-rolled fixed modal overlay (${overlays.length}×) bypasses installed overlay primitive "${dialogPrim.name}".`,
          locations: overlays,
          fix: {
            kind: "add-import-and-replace",
            target: "fixed inset-0 z-50",
            replacement: `<${compName}>`,
            import: {
              source: importSource,
              named: [compName],
            },
            summary: `Replace hand-rolled modal overlay with <${compName}> from "${importSource}".`,
          },
        });
      }
    }
  }

  // Rule 12: `kanon/shell-tamper`
  if (config.rules.shellTamper !== "off" && v2Ctx?.shellViolations) {
    for (const violation of v2Ctx.shellViolations) {
      diagnostics.push({
        ruleId: "kanon/shell-tamper",
        severity: config.rules.shellTamper,
        file: violation.file,
        line: 1,
        column: 1,
        fingerprint: `kanon/shell-tamper::${violation.shellId}`,
        message: `Locked Surface AppShell "${violation.shellId}" was tampered with: ${violation.reason}`,
        fix: {
          kind: "run-command",
          command: "npx kanon-ui architect --restore-shells",
          summary:
            "Restore locked Surface AppShell physics via `npx kanon-ui architect --restore-shells` (or run `npx kanon-ui unlock` if human-intended).",
        },
      });
    }
  }

  // Rule 13: `kanon/surface-topology-mismatch`
  // Honors exact configured severity (defaults to "warn" per AGENTS.md provable-only CI error contract)
  // and groups per `(file, kind)` so fingerprints stay line-shift stable across edits.
  if (config.rules.surfaceTopologyMismatch !== "off") {
    const effectiveSeverity = config.rules.surfaceTopologyMismatch;
    const shellFile =
      matchingLockedShell?.file ?? `${config.shellDir}/${shellTemplate.defaultFileName}`;
    const shellImportSource = resolveShellImportSpecifier(shellFile, config);

    for (const file of inventory.files) {
      if (!file.topologyFindings || file.topologyFindings.length === 0) {
        continue;
      }
      if (isMarketingOptOutPath(file.file)) {
        continue;
      }

      const byKind = new Map<string, typeof file.topologyFindings>();
      for (const finding of file.topologyFindings) {
        const applies =
          (finding.kind === "hero-leak" && isAppSurface) ||
          (finding.kind === "marketing-footer-leak" && isAppSurface) ||
          (finding.kind === "mobile-wide-table" && surface === "mobile-app") ||
          (finding.kind === "missing-shell-on-route" &&
            isAppSurface &&
            matchingLockedShell !== undefined);
        if (!applies) {
          continue;
        }
        const bucket = byKind.get(finding.kind) ?? [];
        bucket.push(finding);
        byKind.set(finding.kind, bucket);
      }

      for (const [kind, grouped] of byKind) {
        const first = grouped[0];
        if (!first) {
          continue;
        }
        const locations = grouped.map((f) => toFindingLocation(file.file, f));
        const suffix = grouped.length > 1 ? ` (${grouped.length}×)` : "";
        diagnostics.push({
          ruleId: "kanon/surface-topology-mismatch",
          severity: effectiveSeverity,
          file: file.file,
          line: first.line,
          column: first.column ?? 1,
          ...(first.endLine !== undefined ? { endLine: first.endLine } : {}),
          ...(first.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
          fingerprint: `kanon/surface-topology-mismatch::${file.file}::${kind}`,
          message: `Surface topology mismatch for "${surface}" (${kind})${suffix}: ${first.detail}.`,
          locations,
          fix: {
            kind: "wrap-in-shell",
            shellId: matchingLockedShell?.shellId ?? shellTemplate.shellId,
            import: {
              source: shellImportSource,
              named: [shellTemplate.componentName],
            },
            requiredSlots: matchingLockedShell?.requiredSlots ?? [...shellTemplate.requiredSlots],
            summary: `Compose <${shellTemplate.componentName}> from "${shellImportSource}" instead of web Landing Page / document-scroll layout.`,
          },
        });
      }
    }
  }

  // Rule 14: `kanon/primitive-api-mismatch` (grouped per `(file, component, prop, value)` for baseline count tracking)
  if (config.rules.primitiveApiMismatch !== "off") {
    for (const file of inventory.files) {
      const grouped = new Map<
        string,
        {
          sample: NonNullable<typeof file.primitiveMismatchFindings>[number];
          locations: SourceLocation[];
        }
      >();
      for (const m of file.primitiveMismatchFindings ?? []) {
        const key =
          m.kind === "unknown-variant-literal"
            ? `${m.kind}::${m.component}::${m.prop}=${m.value ?? ""}`
            : `${m.kind}::${m.component}::${m.prop}`;
        const existing = grouped.get(key);
        const loc = toFindingLocation(file.file, m);
        if (existing) {
          existing.locations.push(loc);
        } else {
          grouped.set(key, { sample: m, locations: [loc] });
        }
      }

      for (const { sample: m, locations } of grouped.values()) {
        const countSuffix = locations.length > 1 ? ` (${locations.length}×)` : "";
        if (m.kind === "as-child-on-base-ui") {
          diagnostics.push({
            ruleId: "kanon/primitive-api-mismatch",
            severity: config.rules.primitiveApiMismatch,
            file: file.file,
            line: m.line,
            column: m.column ?? 1,
            ...(m.endLine !== undefined ? { endLine: m.endLine } : {}),
            ...(m.endColumn !== undefined ? { endColumn: m.endColumn } : {}),
            fingerprint: `kanon/primitive-api-mismatch::${file.file}::${m.component}::asChild`,
            message: `<${m.component}> is built on Base UI and does not support Radix "asChild"${countSuffix}; use the "render={<element />}" prop instead.`,
            locations,
            fix: {
              kind: "replace",
              target: "asChild",
              replacement: "render={<.../>}",
              summary: `Replace "asChild" on <${m.component}> with Base UI's "render" element prop.`,
            },
          });
        } else if (m.kind === "render-on-radix") {
          diagnostics.push({
            ruleId: "kanon/primitive-api-mismatch",
            severity: config.rules.primitiveApiMismatch,
            file: file.file,
            line: m.line,
            column: m.column ?? 1,
            ...(m.endLine !== undefined ? { endLine: m.endLine } : {}),
            ...(m.endColumn !== undefined ? { endColumn: m.endColumn } : {}),
            fingerprint: `kanon/primitive-api-mismatch::${file.file}::${m.component}::render`,
            message: `<${m.component}> is built on Radix UI and does not accept Base UI's "render={<... />}" JSX prop${countSuffix}; use "asChild" with a direct child element.`,
            locations,
            fix: {
              kind: "replace",
              target: "render={...}",
              replacement: "asChild",
              summary: `Replace "render={...}" on <${m.component}> with Radix "asChild".`,
            },
          });
        } else if (m.kind === "unknown-variant-literal") {
          const allowed = m.allowedValues ?? [];
          const fallback = allowed.includes("default") ? "default" : (allowed[0] ?? "default");
          diagnostics.push({
            ruleId: "kanon/primitive-api-mismatch",
            severity: config.rules.primitiveApiMismatch,
            file: file.file,
            line: m.line,
            column: m.column ?? 1,
            ...(m.endLine !== undefined ? { endLine: m.endLine } : {}),
            ...(m.endColumn !== undefined ? { endColumn: m.endColumn } : {}),
            fingerprint: `kanon/primitive-api-mismatch::${file.file}::${m.component}::${m.prop}=${m.value ?? ""}`,
            message: `<${m.component}> does not define ${m.prop}="${m.value ?? ""}"${countSuffix} (allowed: ${allowed.join(", ")}).`,
            locations,
            fix: {
              kind: "replace",
              target: `${m.prop}="${m.value ?? ""}"`,
              replacement: `${m.prop}="${fallback}"`,
              summary: `Replace ${m.prop}="${m.value ?? ""}" on <${m.component}> with an allowed variant (${allowed.join(", ")}).`,
            },
          });
        }
      }
    }
  }

  // Rule 15: `kanon/nested-card-entropy`
  if (config.rules.nestedCardEntropy !== "off") {
    for (const file of inventory.files) {
      const findings = file.nestedCardFindings;
      if (!findings || findings.length === 0) {
        continue;
      }
      const first = findings[0];
      const locations: SourceLocation[] = findings.map((f) => toFindingLocation(file.file, f));
      diagnostics.push({
        ruleId: "kanon/nested-card-entropy",
        severity: config.rules.nestedCardEntropy,
        file: file.file,
        line: first?.line ?? 1,
        column: first?.column ?? 1,
        ...(first?.endLine !== undefined ? { endLine: first.endLine } : {}),
        ...(first?.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
        fingerprint: `kanon/nested-card-entropy::${file.file}`,
        message: `Bordered padded card/box nested inside outer bordered card (${findings.length}×, max depth ${Math.max(...findings.map((f) => f.depth))}); causes Box-in-Box visual clutter.`,
        locations,
        fix: {
          kind: "unwrap-container",
          outerLine: first?.outerLine ?? 1,
          innerLine: first?.line ?? 1,
          recommendedSeparator: "hairline-border-b",
          summary: `Unwrap inner bordered card at ${file.file}:${first?.line ?? 1} and separate sections with a 1px hairline border-b or tonal bg-surface-2 step.`,
        },
      });
    }
  }

  // Rule 16: `kanon/slop-cliche`
  if (config.rules.slopCliche !== "off") {
    for (const file of inventory.files) {
      const findings = file.slopClicheFindings;
      if (!findings || findings.length === 0) {
        continue;
      }
      const filtered = findings.filter((f) => {
        if (f.kind === "emoji-chrome-icon") {
          return isAppSurface;
        }
        return isAppSurface || v2Ctx?.activeCanon?.id === "swiss-editorial";
      });
      if (filtered.length === 0) {
        continue;
      }
      const first = filtered[0];
      const locations: SourceLocation[] = filtered.map((f) => toFindingLocation(file.file, f));
      const labels = [...new Set(filtered.map((f) => `${f.kind} (${f.token})`))].slice(0, 3);
      diagnostics.push({
        ruleId: "kanon/slop-cliche",
        severity: config.rules.slopCliche,
        file: file.file,
        line: first?.line ?? 1,
        column: first?.column ?? 1,
        ...(first?.endLine !== undefined ? { endLine: first.endLine } : {}),
        ...(first?.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
        fingerprint: `kanon/slop-cliche::${file.file}`,
        message: `AI Slop visual cliché detected (${filtered.length}×): ${labels.join(", ")}.`,
        locations,
        fix: {
          kind: "refactor",
          target: first?.token ?? file.file,
          file: file.file,
          summary:
            "Remove unprompted purple/indigo gradients, blur-3xl orbs, or Emoji chrome icons; use semantic bg-surface-* tokens and vector SVG icon primitives.",
        },
      });
    }
  }

  // Rule 17: `kanon/typographic-entropy`
  if (config.rules.typographicEntropy !== "off") {
    for (const file of inventory.files) {
      for (const finding of file.typographicEntropyFindings ?? []) {
        if (finding.distinctSizes.length <= maxSizesAllowed) {
          continue;
        }
        diagnostics.push({
          ruleId: "kanon/typographic-entropy",
          severity: config.rules.typographicEntropy,
          file: file.file,
          line: finding.line,
          column: finding.column ?? 1,
          ...(finding.endLine !== undefined ? { endLine: finding.endLine } : {}),
          ...(finding.endColumn !== undefined ? { endColumn: finding.endColumn } : {}),
          fingerprint: `kanon/typographic-entropy::${file.file}::${finding.componentName}`,
          message: `Component "${finding.componentName}" mixes ${finding.distinctSizes.length} distinct font sizes (${finding.distinctSizes.join(", ")}); max recommended is ${maxSizesAllowed}.`,
          fix: {
            kind: "refactor",
            target: finding.componentName,
            file: file.file,
            summary: `Collapse typography in "${finding.componentName}" to <= ${maxSizesAllowed} Canon scale steps (micro, base chrome, section heading, title).`,
          },
        });
      }
    }
  }

  // Rule 18: `kanon/missing-tabular-nums`
  const requireTabular = v2Ctx?.activeCanon?.typography.requireTabularNumsOnMetrics ?? true;
  if (config.rules.missingTabularNums !== "off" && requireTabular) {
    for (const file of inventory.files) {
      const locs = file.missingTabularNumsLocations;
      if (!locs || locs.length === 0) {
        continue;
      }
      const first = locs[0];
      diagnostics.push({
        ruleId: "kanon/missing-tabular-nums",
        severity: config.rules.missingTabularNums,
        file: file.file,
        line: first?.line ?? 1,
        column: first?.column ?? 1,
        ...(first?.endLine !== undefined ? { endLine: first.endLine } : {}),
        ...(first?.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
        fingerprint: `kanon/missing-tabular-nums::${file.file}`,
        message: `Numeric metric or data cell (${locs.length}×) lacks "tabular-nums" (or "font-mono"), causing layout jitter when digits update.`,
        locations: locs,
        fix: {
          kind: "refactor",
          target: "tabular-nums",
          file: file.file,
          summary: `Add "tabular-nums" to numeric table cells and KPI stat counters in ${file.file}.`,
        },
      });
    }
  }

  // Rule 19: `kanon/optical-radius-mismatch`
  if (config.rules.opticalRadiusMismatch !== "off") {
    for (const file of inventory.files) {
      const findings = file.opticalRadiusFindings;
      if (!findings || findings.length === 0) {
        continue;
      }
      const first = findings[0];
      const locations: SourceLocation[] = findings.map((f) => toFindingLocation(file.file, f));
      diagnostics.push({
        ruleId: "kanon/optical-radius-mismatch",
        severity: config.rules.opticalRadiusMismatch,
        file: file.file,
        line: first?.line ?? 1,
        column: first?.column ?? 1,
        ...(first?.endLine !== undefined ? { endLine: first.endLine } : {}),
        ...(first?.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
        fingerprint: `kanon/optical-radius-mismatch::${file.file}`,
        message: `Inner container border-radius (${first?.innerRadiusPx ?? 0}px) >= outer padded container radius (${first?.outerRadiusPx ?? 0}px with ${first?.paddingPx ?? 0}px padding); breaks concentric curvature (r_inner < r_outer).`,
        locations,
        fix: {
          kind: "refactor",
          target: file.file,
          file: file.file,
          summary: `Reduce inner container radius below ${first?.outerRadiusPx ?? 8}px (concentric ideal: max(2px, r_outer - padding)).`,
        },
      });
    }
  }

  // Rule 20: `kanon/dark-mode-asymmetry`
  // Only evaluate when dark-mode tokens exist or active Canon is dark-first/adaptive so light-only apps have 0 FPs.
  const repoParticipatesInDarkMode =
    inventory.cssTokens.some((t) => Boolean(t.darkValue)) ||
    (v2Ctx?.activeCanon !== undefined && v2Ctx.activeCanon.defaultColorScheme !== "light-first");
  if (config.rules.darkModeAsymmetry !== "off" && repoParticipatesInDarkMode) {
    const asymmetricTokens = inventory.cssTokens.filter((tok) => {
      if (tok.darkValue) {
        return false;
      }
      if (tok.name.startsWith("--color-")) {
        return false; // Tailwind @theme aliases (`--color-bg: var(--bg)`) map underlying vars
      }
      // Light-on-dark button/badge foreground tokens (e.g. `--primary-foreground: #fafafa`) intentionally stay light in both themes
      if (tok.name.endsWith("-foreground")) {
        return false;
      }
      const group = classifyTokenGroup(tok.name);
      if (group !== "Surface" && group !== "Color") {
        return false;
      }
      return isLightCssColorLiteral(tok.lightValue);
    });

    if (asymmetricTokens.length > 0) {
      const first = asymmetricTokens[0];
      const locations: SourceLocation[] = asymmetricTokens.map((t) => ({
        file: t.file ?? primaryTokenFile,
        line: t.line,
        column: 1,
      }));
      diagnostics.push({
        ruleId: "kanon/dark-mode-asymmetry",
        severity: config.rules.darkModeAsymmetry,
        file: first?.file ?? primaryTokenFile,
        line: first?.line ?? 1,
        column: 1,
        // Key on primaryTokenFile so fixing the first CSS file does not churn fingerprints for remaining files
        fingerprint: `kanon/dark-mode-asymmetry::${primaryTokenFile}`,
        message: `${asymmetricTokens.length} light surface/color token(s) (${asymmetricTokens
          .slice(0, 4)
          .map((t) => t.name)
          .join(
            ", ",
          )}) have no dark-mode counterpart in .dark or @media (prefers-color-scheme: dark).`,
        items: asymmetricTokens.map((t) => t.name),
        locations,
        fix: {
          kind: "define-token",
          target: first?.name ?? "--background",
          file: first?.file ?? primaryTokenFile,
          block: ".dark",
          candidates: [],
          summary: `Define dark-mode counterparts in .dark (or use CSS light-dark()) for ${asymmetricTokens
            .slice(0, 4)
            .map((t) => t.name)
            .join(", ")}.`,
        },
      });
    }
  }

  // Rule 21: `kanon/dark-shadow-elevation`
  const enforcesLuminanceHairline =
    v2Ctx?.activeCanon?.spatial.darkElevationStrategy === "luminance-hairline" ||
    surface === "desktop-app" ||
    surface === "dense-workspace";
  if (config.rules.darkShadowElevation !== "off" && enforcesLuminanceHairline) {
    for (const file of inventory.files) {
      const locs = file.darkShadowLocations;
      if (!locs || locs.length === 0) {
        continue;
      }
      const first = locs[0];
      diagnostics.push({
        ruleId: "kanon/dark-shadow-elevation",
        severity: config.rules.darkShadowElevation,
        file: file.file,
        line: first?.line ?? 1,
        column: first?.column ?? 1,
        ...(first?.endLine !== undefined ? { endLine: first.endLine } : {}),
        ...(first?.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
        fingerprint: `kanon/dark-shadow-elevation::${file.file}`,
        message: `Heavy drop-shadow utility (shadow-lg/xl/2xl) used on non-floating layout panel (${locs.length}×) without "dark:shadow-none".`,
        locations: locs,
        fix: {
          kind: "refactor",
          target: "shadow-xl",
          file: file.file,
          summary: `Use tonal surface elevation (bg-surface-1/2 + 1px border-border) or append "dark:shadow-none" in ${file.file}.`,
        },
      });
    }
  }

  // Rule 22: `kanon/facade-control`
  if (config.rules.facadeControl !== "off") {
    for (const file of inventory.files) {
      const findings = file.facadeControlFindings;
      if (!findings || findings.length === 0) {
        continue;
      }
      const first = findings[0];
      const locations: SourceLocation[] = findings.map((f) => toFindingLocation(file.file, f));
      const breakdown = [...new Set(findings.map((f) => `<${f.tag}> (${f.kind})`))].slice(0, 3);
      diagnostics.push({
        ruleId: "kanon/facade-control",
        severity: config.rules.facadeControl,
        file: file.file,
        line: first?.line ?? 1,
        column: first?.column ?? 1,
        ...(first?.endLine !== undefined ? { endLine: first.endLine } : {}),
        ...(first?.endColumn !== undefined ? { endColumn: first.endColumn } : {}),
        fingerprint: `kanon/facade-control::${file.file}`,
        message: `Dead or placeholder interactive control (${findings.length}×): ${breakdown.join(", ")}.`,
        locations,
        fix: {
          kind: "refactor",
          target: first?.tag ?? "Button",
          file: file.file,
          summary: `Wire real state/mutation/navigation handlers or explicitly mark unimplemented controls as disabled in ${file.file}.`,
        },
      });
    }
  }

  return diagnostics;
}
