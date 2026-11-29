import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { KanonConfigSchema } from "@kanon/core";
import { afterEach, describe, expect, it } from "vitest";
import { applyBaseline, createBaseline, renderHtmlReport, scanRepository } from "./index.js";

const tempDirs: string[] = [];

function createFixtureRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kanon-scanner-"));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("@kanon/scanner", () => {
  it("reports zero errors on a clean repository using governed primitives and synced tokens", async () => {
    const repo = createFixtureRepo({
      "DESIGN.md": [
        "| Token | Light Value |",
        "| --- | --- |",
        "| `--background` | `oklch(0.985 0.002 75)` |",
        "| `--primary` | `oklch(0.615 0.195 40)` |",
        "| `--chart-1` .. `--chart-5` | Signal Orange (`42deg`), Blue (`248deg`) |",
      ].join("\n"),
      "src/server/service.ts": `${Array.from({ length: 450 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`,
      "src/styles/global.css": [
        "@import 'tailwindcss';",
        "@theme inline {",
        "  --color-background: var(--background);",
        "  --color-primary: var(--primary);",
        "}",
        ":root {",
        "  --background: oklch(0.985 0.002 75);",
        "  --primary: oklch(0.615 0.195 40);",
        "}",
      ].join("\n"),
      "src/components/ui/button.tsx": [
        "import { cva } from 'class-variance-authority';",
        "const buttonVariants = cva('inline-flex', { variants: { variant: { default: '', outline: '' }, size: { sm: '', lg: '' } } });",
        "export function Button() { return null; }",
        "export { buttonVariants };",
      ].join("\n"),
      "src/pages/Home.tsx": [
        "import { Button } from '@/components/ui/button';",
        "export function Home() { return <main className='bg-(--background)' style={{ color: 'var(--primary)' }}><Button /></main>; }",
      ].join("\n"),
    });

    const config = KanonConfigSchema.parse({});
    const result = await scanRepository(repo, config);

    expect(result.inventory.primitives).toHaveLength(1);
    expect(result.inventory.primitives[0]?.variants).toEqual([
      "size:lg",
      "size:sm",
      "variant:default",
      "variant:outline",
    ]);
    expect(result.diagnostics).toEqual([]);
    expect(result.contextMarkdown).toContain("# Kanon Design System Context");
  });

  it("enforces 3-tier severity: provable errors vs governance warnings vs agent advisories", async () => {
    const repo = createFixtureRepo({
      "DESIGN.md": [
        "| Token | Light Value |",
        "| --- | --- |",
        "| `--accent-text` | `oklch(0.49 0.175 36)` |",
        "| `--primary` | `oklch(0.62 0.195 40)` |",
      ].join("\n"),
      "src/styles/global.css": [
        ":root {",
        "  --brand-text: oklch(0.49 0.175 36);",
        "  --primary: oklch(0.615 0.195 40);",
        "}",
        ".cf-panel { border: 1px solid var(--missing-border); }",
      ].join("\n"),
      "src/components/ui/card.tsx": "export function Card() { return null; }",
      "src/components/ui/button.tsx": "export function Button() { return null; }",
      "src/views/Dashboard.tsx": [
        "import { useState } from 'react';",
        "export function Dashboard() {",
        "  const [a] = useState(1); const [b] = useState(2); const [c] = useState(3);",
        "  const [d] = useState(4); const [e] = useState(5);",
        "  return (",
        "    <div className='cf-panel text-[11px] bg-(--ghost-surface)'>",
        "      <div className='cf-panel text-[11px]' />",
        "      <div className='cf-panel text-[11px]' />",
        "      <span className='text-[11px]' />",
        "      <span className='text-[11px]' />",
        "      <button type='button'>Raw</button>",
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
    });

    const config = KanonConfigSchema.parse({});
    const result = await scanRepository(repo, config);

    const byRule = new Map(result.diagnostics.map((d) => [d.ruleId, d.severity]));
    expect(byRule.get("kanon/token-drift")).toBe("error");
    expect(byRule.get("kanon/undefined-token")).toBe("error");
    expect(byRule.get("kanon/shadow-ui")).toBe("warn");
    expect(byRule.get("kanon/unused-primitive")).toBe("warn");
    expect(byRule.get("kanon/repeated-arbitrary-value")).toBe("warn");
    expect(byRule.get("kanon/state-soup")).toBe("advisory");

    const undefinedTokens = result.diagnostics
      .filter((d) => d.ruleId === "kanon/undefined-token")
      .map((d) => d.fingerprint);
    expect(undefinedTokens).toEqual([
      "kanon/undefined-token::src/styles/global.css::--missing-border",
      "kanon/undefined-token::src/views/Dashboard.tsx::--ghost-surface",
    ]);

    const html = renderHtmlReport({
      inventory: result.inventory,
      diagnostics: result.diagnostics,
    });
    expect(html).toContain("Kanon Design System Report");
    expect(html).toContain("kanon/undefined-token");
  });

  it("freezes legacy debt with baseline and reports only new regressions and resolved debt", () => {
    const legacy = [
      {
        ruleId: "kanon/token-drift",
        severity: "error" as const,
        file: "DESIGN.md",
        fingerprint: "kanon/token-drift::DESIGN.md::--primary",
        message: "Drifted",
      },
      {
        ruleId: "kanon/shadow-ui",
        severity: "warn" as const,
        file: "src/styles/global.css",
        fingerprint: "kanon/shadow-ui::src/styles/global.css::.cf-panel",
        message: "Shadow",
      },
    ];

    const baseline = createBaseline(legacy);
    const nextRun = [
      legacy[0]!,
      {
        ruleId: "kanon/undefined-token",
        severity: "error" as const,
        file: "src/App.tsx",
        fingerprint: "kanon/undefined-token::src/App.tsx::--nope",
        message: "Undefined",
      },
    ];

    const diff = applyBaseline(nextRun, baseline);
    expect(diff.active.map((d) => d.fingerprint)).toEqual([
      "kanon/undefined-token::src/App.tsx::--nope",
    ]);
    expect(diff.baselined.map((d) => d.fingerprint)).toEqual([
      "kanon/token-drift::DESIGN.md::--primary",
    ]);
    expect(diff.resolved.map((e) => e.fingerprint)).toEqual([
      "kanon/shadow-ui::src/styles/global.css::.cf-panel",
    ]);
  });
});
