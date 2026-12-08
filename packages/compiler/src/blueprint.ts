import type {
  CanonManifest,
  DensityLevel,
  KanonConfig,
  LockedShellEntry,
  PrimitiveRecord,
  SurfaceArchetype,
  TopologyPreset,
  UiSpec,
} from "@kanon-ui/core";
import { UiSpecSchema } from "@kanon-ui/core";
import type { ShellTemplateSpec } from "./shells/templates.js";

export const BLUEPRINT_MAX_UTF8_BYTES = 1350;

function resolveShellImportSpecifier(
  shellEntry: LockedShellEntry,
  config: Pick<KanonConfig, "uiDir" | "uiImportAliases">,
): string {
  const noExt = shellEntry.file.replace(/\\/g, "/").replace(/\.(?:tsx|ts|jsx|js)$/, "");
  const uiAlias = config.uiImportAliases[0]?.replace(/\/+$/, "");
  if (uiAlias) {
    const normUiDir = config.uiDir.replace(/\\/g, "/").replace(/\/+$/, "");
    // Walk matching trailing path segments between uiAlias and uiDir to derive the shared parent alias
    const aliasParts = uiAlias.split("/");
    const dirParts = normUiDir.split("/");
    let sharedTail = 0;
    while (
      sharedTail < aliasParts.length - 1 &&
      sharedTail < dirParts.length - 1 &&
      aliasParts[aliasParts.length - 1 - sharedTail] === dirParts[dirParts.length - 1 - sharedTail]
    ) {
      sharedTail += 1;
    }
    if (sharedTail > 0) {
      const parentAlias = aliasParts.slice(0, aliasParts.length - sharedTail).join("/");
      const parentDir = dirParts.slice(0, dirParts.length - sharedTail).join("/");
      if (noExt.startsWith(`${parentDir}/`)) {
        return `${parentAlias}/${noExt.slice(parentDir.length + 1)}`;
      }
    }
  }
  if (noExt.startsWith("src/")) {
    return `@/${noExt.slice(4)}`;
  }
  return `@/${noExt}`;
}

function truncateToUtf8Bytes(input: string, maxBytes: number): string {
  if (Buffer.byteLength(input, "utf8") <= maxBytes) {
    return input;
  }
  const suffix = "\n";
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"));
  let end = input.length;
  while (end > 0 && Buffer.byteLength(input.slice(0, end), "utf8") > budget) {
    end -= Math.max(1, Math.floor((Buffer.byteLength(input.slice(0, end), "utf8") - budget) / 2));
  }
  while (end > 0 && Buffer.byteLength(input.slice(0, end), "utf8") > budget) {
    end -= 1;
  }
  return `${input.slice(0, end).trimEnd()}${suffix}`;
}

export interface BlueprintInput {
  config: KanonConfig;
  surface: SurfaceArchetype;
  canon: CanonManifest;
  canonMode: "applied" | "repo-native";
  density: DensityLevel;
  topology: TopologyPreset;
  shellTemplate: ShellTemplateSpec;
  shellEntry: LockedShellEntry;
  primitives: readonly PrimitiveRecord[];
}

/**
 * Generates `.kanon/.cache/blueprint.md` strictly capped at <= 350 tokens (<= 1,350 UTF-8 bytes),
 * pairing ergonomic directives with locked compound AppShell slot assembly.
 */
export function generateBlueprintMarkdown(input: BlueprintInput): string {
  const { surface, canon, canonMode, density, topology, shellTemplate, shellEntry, primitives } =
    input;
  const shellImport = resolveShellImportSpecifier(shellEntry, input.config);
  const canonLabel = canonMode === "repo-native" ? `repo-native (${canon.id} physics)` : canon.id;

  const formatPrimLine = (limit: number): string => {
    const names = primitives
      .slice(0, limit)
      .map((p) => p.exports.find((e) => /^[A-Z]/.test(e)) ?? p.name);
    if (names.length === 0) {
      return "No primitives installed yet; use semantic Tailwind tokens inside AppShell slots.";
    }
    const more = primitives.length > names.length ? ` (+${primitives.length - names.length})` : "";
    return `\`${input.config.uiImportAliases[0] ?? input.config.uiDir}\`: ${names.join(", ")}${more}`;
  };

  const viewportLaw =
    surface === "editorial-web"
      ? "Document vertical scroll (`min-h-dvh overflow-x-clip`); asymmetric 12-col architectural grid."
      : surface === "mobile-app"
        ? "Locked `h-dvh overflow-hidden`; respect `safe-area-inset`; `44x44px` (`min-h-11 min-w-11`) touch targets."
        : "Locked `h-dvh overflow-hidden`; scroll ONLY inside pane slots (`Sidebar`, `Canvas`, `DetailPane`).";

  const elevationLaw =
    canon.spatial.darkElevationStrategy === "luminance-hairline"
      ? "`bg-background` -> `bg-surface-1` -> `bg-surface-2` + `1px` `border-border` (ZERO `shadow-lg/xl` in dark mode)."
      : canon.spatial.darkElevationStrategy === "ambient-shadow"
        ? "`bg-background` -> `bg-surface-1` with restrained ambient shadows on floating overlays only."
        : "`bg-background` -> `bg-surface-1` + `1px` `border-border` tinted hairlines.";

  const metricsLine = canon.typography.requireTabularNumsOnMetrics
    ? "- Metrics: `tabular-nums` mandatory on all numbers, prices, timestamps, IDs, and table cells."
    : "- Metrics: Keep numeric typography aligned and consistent across rows.";

  const taste1 = canon.tasteDirectives[0] ?? "";
  const taste2 = canon.tasteDirectives[1] ?? "";

  const buildLines = (opts: {
    includeTaste1: boolean;
    includeTaste2: boolean;
    primLimit: number;
  }) =>
    [
      "# Kanon Design Blueprint (LOCKED)",
      `- Surface: \`${surface}\` (\`${topology}\`) | Canon: \`${canonLabel}\` (\`${canon.defaultColorScheme}\`, \`${density}\`)`,
      `- Shell: \`import { ${shellTemplate.componentName} } from "${shellImport}"\``,
      `- Slots: ${shellEntry.requiredSlots.map((s) => `\`${s}\``).join(" + ")}`,
      "",
      "## Spatial & Aesthetic Physics",
      `- Viewport: ${viewportLaw}`,
      `- Controls: \`${canon.spatial.controlHeightPx}px\` height, \`${canon.typography.baseSizePx}px\` base type, inner radius \`${canon.spatial.baseRadiusPx}px\` (outer = inner + pad).`,
      `- Elevation: ${elevationLaw}`,
      metricsLine,
      ...(opts.includeTaste1 && taste1 ? [`- Craft: ${taste1}`] : []),
      ...(opts.includeTaste2 && taste2 ? [`- Ergonomics: ${taste2}`] : []),
      "",
      "## Primitives & States",
      `- Reuse: ${formatPrimLine(opts.primLimit)}`,
      "- States: Model `loading` (skeleton), `empty` (actionable zero-state), `error` (retry), `ready`.",
      "",
      "## Banned Slop (`kanon hook` blocks on exit 2)",
      "- NO marketing Hero (`py-16/20`, centered `text-4xl+`) or 3-card feature grids in app routes.",
      `- NO nested Card-in-Card (max depth=${canon.spatial.maxBorderedCardNestingDepth}); NO purple gradients, emoji icons, or no-op \`onClick\`.`,
    ].join("\n") + "\n";

  const tiers = [
    { includeTaste1: true, includeTaste2: true, primLimit: 12 },
    { includeTaste1: true, includeTaste2: false, primLimit: 12 },
    { includeTaste1: false, includeTaste2: false, primLimit: 12 },
    { includeTaste1: false, includeTaste2: false, primLimit: 6 },
    { includeTaste1: false, includeTaste2: false, primLimit: 3 },
  ];

  let result = "";
  for (const tier of tiers) {
    result = buildLines(tier);
    if (Buffer.byteLength(result, "utf8") <= BLUEPRINT_MAX_UTF8_BYTES) {
      return result;
    }
  }
  return truncateToUtf8Bytes(result, BLUEPRINT_MAX_UTF8_BYTES);
}

export function buildCompiledUiSpec(options: {
  viewId: string;
  intent: string;
  surface: SurfaceArchetype;
  canonId: string;
  shellTemplate: ShellTemplateSpec;
  primitives: readonly PrimitiveRecord[];
}): UiSpec {
  const cleanId =
    options.viewId
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "main";

  const hasPrim = (name: string) => options.primitives.some((p) => p.name === name);

  return UiSpecSchema.parse({
    id: cleanId,
    title: options.intent.trim().slice(0, 120) || `${options.surface} view`,
    surface: options.surface,
    canon: options.canonId,
    shellId: options.shellTemplate.shellId,
    reuseMap: options.shellTemplate.requiredSlots.map((slot) => ({
      region: slot,
      action: "reuse" as const,
      component: `${options.shellTemplate.componentName}.${slot}`,
      variants: [],
    })),
    stateMatrix: [
      {
        state: "loading",
        primitive: hasPrim("skeleton") ? "Skeleton" : "div[aria-busy=true]",
        behavior: "Preserve fixed pane geometry with zero layout shift",
      },
      {
        state: "empty",
        primitive: hasPrim("button") ? "Button" : "ZeroStatePanel",
        behavior: "Render concise empty state with primary creation action",
      },
      {
        state: "error",
        primitive: hasPrim("alert") ? "Alert" : "div[role=alert]",
        behavior: "Display actionable failure reason and inline retry trigger",
      },
      {
        state: "ready",
        primitive: options.shellTemplate.componentName,
        behavior: "Populate locked AppShell slots adhering to Canon density and tabular-nums",
      },
    ],
    edgeCases: [
      "Long labels truncate cleanly with min-w-0 and truncate",
      "Dark and light surface contrast verified via OKLCH ladder",
    ],
  });
}
