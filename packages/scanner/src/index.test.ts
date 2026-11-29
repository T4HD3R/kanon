import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { KanonConfigSchema } from "@kanon/core";
import { afterEach, describe, expect, it } from "vitest";
import { scanRepository } from "./index.js";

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
        "export function Home() { return <main className='bg-background'><Button /></main>; }",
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
    expect(result.inventory.primitives[0]?.usageCount).toBe(1);
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.diagnostics.some((d) => d.ruleId === "kanon/god-view")).toBe(false);
    expect(result.contextMarkdown).toContain("# Kanon Design System Context");
  });

  it("catches token drift, shadow UI, unused primitives, repeated arbitrary values, and state soup", async () => {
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
        ".cf-panel { border: 1px solid #ccc; }",
      ].join("\n"),
      "src/components/ui/card.tsx": "export function Card() { return null; }",
      "src/components/ui/button.tsx": "export function Button() { return null; }",
      "src/views/Dashboard.tsx": [
        "import { useState } from 'react';",
        "export function Dashboard() {",
        "  const [a] = useState(1); const [b] = useState(2); const [c] = useState(3);",
        "  const [d] = useState(4); const [e] = useState(5);",
        "  return (",
        "    <div className='cf-panel text-[11px]'>",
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
    const ruleIds = new Set(result.diagnostics.map((d) => d.ruleId));

    expect(ruleIds.has("kanon/token-drift")).toBe(true);
    expect(ruleIds.has("kanon/unused-primitive")).toBe(true);
    expect(ruleIds.has("kanon/shadow-ui")).toBe(true);
    expect(ruleIds.has("kanon/repeated-arbitrary-value")).toBe(true);
    expect(ruleIds.has("kanon/state-soup")).toBe(true);
  });
});
