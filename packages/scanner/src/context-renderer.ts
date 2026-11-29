import type { Diagnostic, Inventory } from "@kanon/core";

/**
 * Renders a concise, always-fresh Markdown context file (.kanon/.cache/context.md)
 * derived directly from scanned code and CSS tokens for AI coding agents.
 */
export function renderContextMarkdown(
  inventory: Inventory,
  diagnostics: readonly Diagnostic[],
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
    "",
    `- **Root**: \`${inventory.root}\``,
    `- **Scanned**: ${inventory.files.length} files, ${inventory.primitives.length} UI primitives (${used.length} used / ${unused.length} unused), ${inventory.cssTokens.length} CSS tokens (${inventory.durationMs}ms)`,
    `- **Findings**: ${errorCount} error(s), ${warnCount} warning(s), ${advisoryCount} advisory note(s)`,
    "",
    "## Installed UI Primitives",
    "",
    "| Primitive | Exports | Variants | Usages |",
    "| :--- | :--- | :--- | ---: |",
  ];

  for (const prim of inventory.primitives) {
    const expStr = prim.exports.slice(0, 6).join(", ") || "-";
    const varStr = prim.variants.slice(0, 6).join(", ") || "-";
    lines.push(`| \`${prim.name}\` | ${expStr} | ${varStr} | ${prim.usageCount} |`);
  }

  const semanticTokens = inventory.cssTokens.filter((t) => t.themeMapped || t.lightValue);
  lines.push("", "## Semantic CSS Tokens", "");
  for (const tok of semanticTokens.slice(0, 40)) {
    const val = tok.lightValue ? `: \`${tok.lightValue}\`` : "";
    lines.push(`- \`${tok.name}\`${val}`);
  }

  if (diagnostics.length > 0) {
    lines.push("", "## Active Engineering Guardrails & Agent Advisories", "");
    for (const d of diagnostics.slice(0, 25)) {
      const fixNote = d.fix?.command ? ` (fix: \`${d.fix.command}\`)` : "";
      lines.push(
        `- **[${d.severity.toUpperCase()}] \`${d.ruleId}\`** (\`${d.file}:${d.line}\`): ${d.message}${fixNote}`,
      );
    }
  }

  lines.push("");
  return lines.join("\n");
}
