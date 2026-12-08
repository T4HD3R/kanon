import path from "node:path";
import type { CssTokenRecord, Diagnostic, Inventory, KanonConfig } from "@kanon-ui/core";

export type TokenSemanticGroup = "Surface" | "Color" | "Typography" | "Radius & Spacing" | "Other";

const TOKEN_GROUP_ORDER: readonly TokenSemanticGroup[] = [
  "Surface",
  "Color",
  "Typography",
  "Radius & Spacing",
  "Other",
];

function toPosix(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function normalizeRelPosix(p: string): string {
  const normalized = path.posix.normalize(toPosix(p));
  return normalized.startsWith("./") ? normalized.slice(2) : normalized;
}

/**
 * Resolves the canonical import specifier an AI agent should use for an installed UI primitive,
 * Surface AppShell, or composite component.
 */
export function resolvePrimitiveImportPath(
  primFile: string,
  config?: Pick<KanonConfig, "uiDir" | "uiImportAliases">,
): string {
  const normFile = normalizeRelPosix(primFile).replace(/\.(?:tsx|ts|jsx|js|mjs|cjs)$/, "");
  const primaryAlias = config?.uiImportAliases?.[0] ? toPosix(config.uiImportAliases[0]) : "";
  if (!primaryAlias) {
    return normFile;
  }

  const normUiDir = config?.uiDir ? normalizeRelPosix(config.uiDir) : "";
  if (normUiDir && normFile.startsWith(`${normUiDir}/`)) {
    const relInsideUi = normFile.slice(normUiDir.length + 1);
    return `${primaryAlias}/${relInsideUi}`;
  }

  if (primaryAlias.startsWith("@/")) {
    const withoutSrc = normFile.replace(/^src\//, "");
    return `@/${withoutSrc}`;
  }

  const baseName = normFile.split("/").pop() ?? normFile;
  return `${primaryAlias}/${baseName}`;
}

/**
 * Classifies a CSS custom property into a compact semantic category for agent context tables.
 */
export function classifyTokenGroup(tokenName: string): TokenSemanticGroup {
  const lower = tokenName.toLowerCase();

  if (
    /^--(?:font|leading|tracking|line-height|letter-spacing|type)(?:-|$)/.test(lower) ||
    /^--text-(?:2xs|xs|sm|base|md|lg|xl|\d)/.test(lower)
  ) {
    return "Typography";
  }

  if (
    /^--(?:radius|rounded|spacing|space|gap|size|container|padding|margin|width|height|breakpoint|z)(?:-|$)/.test(
      lower,
    ) ||
    /(?:^|-)(?:radius|spacing|gap|width|height)(?:-|$)/.test(lower)
  ) {
    return "Radius & Spacing";
  }

  const isForegroundOrStroke =
    /(?:^|-)(?:foreground|fg|text|border|ring|outline|ink|stroke|fill)(?:-|$)/.test(lower);
  if (
    !isForegroundOrStroke &&
    (/^--(?:bg|background|surface|card|popover|sidebar|panel|canvas|overlay|backdrop|muted)(?:-|$)/.test(
      lower,
    ) ||
      /(?:^|-)(?:surface|background|bg|card|popover|sidebar|panel|canvas|overlay|backdrop)(?:-|$)/.test(
        lower,
      ))
  ) {
    return "Surface";
  }

  if (
    isForegroundOrStroke ||
    /^--(?:color|primary|secondary|accent|destructive|danger|error|warn|warning|success|info|input|chart|brand|link|shadow)(?:-|$)/.test(
      lower,
    ) ||
    /(?:^|-)(?:color|primary|secondary|accent|destructive|danger|error|warning|success|info|chart|brand|shadow)(?:-|$)/.test(
      lower,
    )
  ) {
    return "Color";
  }

  return "Other";
}

/**
 * Renders a high-signal, untruncated Markdown context file (.kanon/.cache/context.md)
 * derived directly from scanned code and CSS tokens for AI coding agents.
 */
export function renderContextMarkdown(
  inventory: Inventory,
  diagnostics: readonly Diagnostic[],
  config?: Pick<KanonConfig, "uiDir" | "uiImportAliases">,
): string {
  const used = inventory.primitives.filter((p) => p.usageCount > 0);
  const unused = inventory.primitives.filter((p) => p.usageCount === 0);
  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warnCount = diagnostics.filter((d) => d.severity === "warn").length;
  const advisoryCount = diagnostics.filter((d) => d.severity === "advisory").length;

  const lines: string[] = [
    "# Kanon Design System Context (Auto-Generated)",
    "",
    "> Derived from repository source by `kanon scan`. Do not hand-edit.",
    "> Use `kanon inspect <primitive-or-token>` for full reference sites.",
    "",
    `- **Root**: \`${inventory.root}\``,
    `- **Scanned**: ${inventory.files.length} files, ${inventory.primitives.length} UI primitives (${used.length} used / ${unused.length} unused), ${inventory.cssTokens.length} CSS tokens (${inventory.durationMs}ms)`,
    `- **Findings**: ${errorCount} error(s), ${warnCount} warning(s), ${advisoryCount} advisory note(s)`,
  ];

  if (inventory.shells && inventory.shells.length > 0) {
    lines.push("", "## Surface AppShells", "");
    lines.push(
      "| Shell | Import | Exports | Slots | Usages |",
      "| :--- | :--- | :--- | :--- | ---: |",
    );
    for (const sh of inventory.shells) {
      const importPath = sh.importSpecifier ?? resolvePrimitiveImportPath(sh.file, config);
      const expStr = sh.exports.length > 0 ? escapeCell(sh.exports.join(", ")) : "-";
      const slotStr = sh.slots && sh.slots.length > 0 ? escapeCell(sh.slots.join(", ")) : "-";
      lines.push(
        `| \`${escapeCell(sh.name)}\` | \`${escapeCell(importPath)}\` | ${expStr} | ${slotStr} | ${sh.usageCount} |`,
      );
    }
  }

  if (inventory.composites && inventory.composites.length > 0) {
    lines.push("", "## Composite Components", "");
    lines.push(
      "| Component | Import | Exports | Slots | Usages |",
      "| :--- | :--- | :--- | :--- | ---: |",
    );
    for (const comp of inventory.composites) {
      const importPath = comp.importSpecifier ?? resolvePrimitiveImportPath(comp.file, config);
      const expStr = comp.exports.length > 0 ? escapeCell(comp.exports.join(", ")) : "-";
      const slotStr = comp.slots && comp.slots.length > 0 ? escapeCell(comp.slots.join(", ")) : "-";
      lines.push(
        `| \`${escapeCell(comp.name)}\` | \`${escapeCell(importPath)}\` | ${expStr} | ${slotStr} | ${comp.usageCount} |`,
      );
    }
  }

  lines.push("", "## Installed UI Primitives", "");

  if (inventory.primitives.length === 0) {
    lines.push("_No installed UI primitives detected._");
  } else {
    lines.push(
      "| Primitive | Import | Exports | Variants | Usages |",
      "| :--- | :--- | :--- | :--- | ---: |",
    );
    for (const prim of inventory.primitives) {
      const importPath = prim.importSpecifier ?? resolvePrimitiveImportPath(prim.file, config);
      const expStr = prim.exports.length > 0 ? escapeCell(prim.exports.join(", ")) : "-";
      const varStr = prim.variants.length > 0 ? escapeCell(prim.variants.join(", ")) : "-";
      lines.push(
        `| \`${escapeCell(prim.name)}\` | \`${escapeCell(importPath)}\` | ${expStr} | ${varStr} | ${prim.usageCount} |`,
      );
    }
  }

  lines.push("", "## CSS Tokens (Semantic Groups)", "");

  if (inventory.cssTokens.length === 0) {
    lines.push("_No CSS custom property tokens detected._");
  } else {
    const grouped = new Map<TokenSemanticGroup, CssTokenRecord[]>();
    for (const group of TOKEN_GROUP_ORDER) {
      grouped.set(group, []);
    }
    for (const tok of inventory.cssTokens) {
      const group = classifyTokenGroup(tok.name);
      grouped.get(group)?.push(tok);
    }

    for (const group of TOKEN_GROUP_ORDER) {
      const tokens = grouped.get(group);
      if (!tokens || tokens.length === 0) {
        continue;
      }
      lines.push(`### ${group} (${tokens.length})`, "");
      lines.push("| Token | Light | Dark | @theme |", "| :--- | :--- | :--- | :---: |");
      for (const tok of tokens) {
        const light = tok.lightValue ? `\`${escapeCell(tok.lightValue)}\`` : "-";
        const dark = tok.darkValue ? `\`${escapeCell(tok.darkValue)}\`` : "-";
        const mapped = tok.themeMapped ? "yes" : "-";
        lines.push(`| \`${escapeCell(tok.name)}\` | ${light} | ${dark} | ${mapped} |`);
      }
      lines.push("");
    }
  }

  if (diagnostics.length > 0) {
    lines.push("## Active Engineering Guardrails & Agent Advisories", "");
    const maxListed = 50;
    for (const d of diagnostics.slice(0, maxListed)) {
      const fixCmd =
        d.fix && "command" in d.fix && typeof d.fix.command === "string"
          ? d.fix.command
          : undefined;
      const fixNote = fixCmd ? ` (fix: \`${fixCmd}\`)` : "";
      lines.push(
        `- **[${d.severity.toUpperCase()}] \`${d.ruleId}\`** (\`${d.file}:${d.line}\`): ${d.message}${fixNote}`,
      );
    }
    if (diagnostics.length > maxListed) {
      lines.push(
        `- _...and ${diagnostics.length - maxListed} more finding(s); run \`kanon check --json\` for the complete list._`,
      );
    }
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}
