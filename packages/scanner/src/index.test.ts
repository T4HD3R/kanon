import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  CHECK_REPORT_SCHEMA_VERSION,
  CheckReportSchema,
  KanonConfigSchema,
  KanonError,
} from "@kanon-ui/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyBaseline,
  createBaseline,
  detectProjectTooling,
  discoverProjectConfig,
  filterDiagnosticsByChangedFiles,
  getChangedFiles,
  inspectTarget,
  KANON_AGENTS_END,
  KANON_AGENTS_START,
  KANON_TOKENS_END,
  KANON_TOKENS_START,
  renderHtmlReport,
  renderSarifReport,
  resolvePrimitiveImportPath,
  scanRepository,
  syncAgentsDoc,
  syncDesignDoc,
} from "./index.js";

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

describe("@kanon-ui/scanner", () => {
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

  it("merges token-drift, reports exact file:line locations, actionable fixes, and valid SARIF 2.1.0", async () => {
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

    // Token drift is merged into ONE diagnostic with all drifted locations, items, and runnable sync command
    const tokenDrifts = result.diagnostics.filter((d) => d.ruleId === "kanon/token-drift");
    expect(tokenDrifts).toHaveLength(1);
    expect(tokenDrifts[0]?.line).toBe(3);
    expect(tokenDrifts[0]?.items).toEqual(["--accent-text", "--primary"]);
    expect(tokenDrifts[0]?.locations).toEqual([
      { file: "DESIGN.md", line: 3, column: 4 },
      { file: "DESIGN.md", line: 4, column: 4 },
    ]);
    expect(tokenDrifts[0]?.fix?.kind).toBe("refactor");
    if (tokenDrifts[0]?.fix?.kind === "refactor") {
      expect(tokenDrifts[0].fix.command).toBe("kanon sync");
    }

    // Repeated arbitrary value lists EVERY file:line location (all 5 lines)
    const arbDiag = result.diagnostics.find((d) => d.ruleId === "kanon/repeated-arbitrary-value");
    expect(arbDiag?.line).toBe(6);
    expect(arbDiag?.locations?.map((l) => ({ file: l.file, line: l.line }))).toEqual([
      { file: "src/views/Dashboard.tsx", line: 6 },
      { file: "src/views/Dashboard.tsx", line: 7 },
      { file: "src/views/Dashboard.tsx", line: 8 },
      { file: "src/views/Dashboard.tsx", line: 9 },
      { file: "src/views/Dashboard.tsx", line: 10 },
    ]);

    // Shadow UI includes CSS declaration line, all usage lines, and direct replacement fix
    const shadowPanel = result.diagnostics.find(
      (d) => d.fingerprint === "kanon/shadow-ui::src/styles/global.css::.cf-panel",
    );
    expect(shadowPanel?.line).toBe(5);
    expect(shadowPanel?.locations).toHaveLength(3);
    expect(shadowPanel?.fix?.kind).toBe("add-import-and-replace");
    if (shadowPanel?.fix?.kind === "add-import-and-replace") {
      expect(shadowPanel.fix.replacement).toBe("<Card>");
    }

    // Undefined tokens include exact line numbers
    const undefinedTokens = result.diagnostics
      .filter((d) => d.ruleId === "kanon/undefined-token")
      .map((d) => ({ file: d.file, line: d.line, fp: d.fingerprint }));
    expect(undefinedTokens).toEqual([
      {
        file: "src/styles/global.css",
        line: 5,
        fp: "kanon/undefined-token::src/styles/global.css::--missing-border",
      },
      {
        file: "src/views/Dashboard.tsx",
        line: 6,
        fp: "kanon/undefined-token::src/views/Dashboard.tsx::--ghost-surface",
      },
    ]);

    // Validate versioned CheckReportSchema + SARIF 2.1.0 + HTML line rendering
    const report = CheckReportSchema.parse({
      schemaVersion: CHECK_REPORT_SCHEMA_VERSION,
      tool: { name: "kanon", version: "0.1.0" },
      root: result.inventory.root,
      durationMs: result.inventory.durationMs,
      summary: {
        files: result.inventory.files.length,
        primitivesUsed: 0,
        primitivesTotal: 2,
        cssTokens: result.inventory.cssTokens.length,
        errors: result.diagnostics.filter((d) => d.severity === "error").length,
        warnings: result.diagnostics.filter((d) => d.severity === "warn").length,
        advisories: result.diagnostics.filter((d) => d.severity === "advisory").length,
      },
      diagnostics: result.diagnostics,
    });

    const sarif = renderSarifReport(report);
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0]?.results.length).toBe(result.diagnostics.length);
    const sarifArb = sarif.runs[0]?.results.find(
      (r) => r.ruleId === "kanon/repeated-arbitrary-value",
    );
    expect(sarifArb?.relatedLocations).toHaveLength(5);

    const html = renderHtmlReport({
      inventory: result.inventory,
      diagnostics: result.diagnostics,
    });
    expect(html).toContain("DESIGN.md:3");
    expect(html).toContain("kanon sync");
    expect(html).toContain("--brand: #d9381e;");
    expect(html).toContain('rel="icon"');
    expect(html).toContain('fill="var(--brand)"');
  });

  it("auto-discovers Next.js App Router without src/ via components.json and resolves barrel UI imports", async () => {
    const repo = createFixtureRepo({
      "components.json": JSON.stringify({
        tailwind: { css: "app/globals.css" },
        aliases: { components: "@/components", ui: "@/components/ui" },
      }),
      "tsconfig.json": `{
        // JSONC comments and trailing commas supported
        "compilerOptions": {
          "baseUrl": ".",
          "paths": { "@/*": ["./*"], },
        },
      }`,
      "app/globals.css": ['@import "tailwindcss";', '@import "./tokens.css";'].join("\n"),
      "app/tokens.css": [
        ":root {",
        "  --surface: oklch(0.98 0.003 80);",
        "  --accent: oklch(0.61 0.18 40);",
        "}",
      ].join("\n"),
      "components/ui/index.ts": [
        'export { Button } from "./button";',
        'export { Card } from "./card";',
      ].join("\n"),
      "components/ui/button.tsx": "export function Button() { return null; }",
      "components/ui/card.tsx": "export function Card() { return null; }",
      "app/page.tsx": [
        'import { Button, Card } from "@/components/ui";',
        "export default function Page() {",
        "  return <Card className='bg-(--surface)' style={{ color: 'var(--accent)' }}><Button /></Card>;",
        "}",
      ].join("\n"),
    });

    const discovered = discoverProjectConfig(repo);
    expect(discovered.config.cssEntry).toBe("app/globals.css");
    expect(discovered.config.uiDir).toBe("components/ui");
    expect(discovered.config.include).toEqual([
      "app/**/*.{ts,tsx,js,jsx,astro}",
      "components/**/*.{ts,tsx,js,jsx,astro}",
    ]);

    const result = await scanRepository(repo, discovered.config);
    expect(result.inventory.cssFiles).toEqual(["app/tokens.css", "app/globals.css"]);
    // Barrel index.ts must NOT be counted as a fake "index" primitive
    expect(result.inventory.primitives.map((p) => p.name)).toEqual(["button", "card"]);
    expect(result.inventory.primitives.every((p) => p.usageCount === 1)).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it("resolves monorepo sibling UI packages via tsconfig paths and components.json", async () => {
    const workspace = createFixtureRepo({
      "packages/ui/src/components/button.tsx": [
        "import { tv } from 'tailwind-variants';",
        "export const buttonStyles = tv({ base: 'inline-flex', variants: { intent: { primary: '', ghost: '' } } });",
        "export function Button() { return null; }",
      ].join("\n"),
      "packages/ui/src/components/index.ts": 'export { Button } from "./button";',
      "apps/web/tsconfig.json": JSON.stringify({
        compilerOptions: {
          paths: {
            "@acme/ui": ["../../packages/ui/src/components/index.ts"],
            "@acme/ui/*": ["../../packages/ui/src/components/*"],
          },
        },
      }),
      "apps/web/components.json": JSON.stringify({
        tailwind: { css: "src/index.css" },
        aliases: { ui: "@acme/ui" },
      }),
      "apps/web/src/index.css": ":root { --brand: #111111; }",
      "apps/web/src/App.tsx": [
        'import { Button } from "@acme/ui";',
        "export function App() { return <div className='bg-(--brand)'><Button /></div>; }",
      ].join("\n"),
    });

    const webDir = path.join(workspace, "apps/web");
    const discovered = discoverProjectConfig(webDir);
    const result = await scanRepository(webDir, discovered.config);

    expect(result.inventory.primitives).toHaveLength(1);
    expect(result.inventory.primitives[0]?.name).toBe("button");
    expect(result.inventory.primitives[0]?.variants).toEqual(["intent:ghost", "intent:primary"]);
    expect(result.inventory.primitives[0]?.usageCount).toBe(1);
    expect(result.diagnostics).toEqual([]);
  });

  it("extracts classes inside cn()/clsx(), handles circular CSS @imports, and enforces reasoned inline ignores", async () => {
    const repo = createFixtureRepo({
      "src/styles/global.css": [
        '@import "./tokens.css";',
        ".cf-panel { border: 1px solid var(--border); }",
        "/* kanon-ignore-next-line kanon/shadow-ui -- intentional sticky shell */",
        ".cf-card-shell { padding: 8px; }",
        ".broken { color: var(--runtime-only); /* kanon-ignore kanon/undefined-token -- host injected */ }",
      ].join("\n"),
      "src/styles/tokens.css": ['@import "./global.css";', ":root { --border: #e4e4e7; }"].join(
        "\n",
      ),
      "src/components/ui/card.tsx": "export function Card() { return null; }",
      "src/components/ui/button.tsx": "export function Button() { return null; }",
      "src/views/Panel.tsx": [
        "import { cn } from '@/lib/utils';",
        "export function Panel({ active }: { active: boolean }) {",
        "  const cls = cn('cf-panel', { 'cf-card-shell': active });",
        "  return (",
        "    <div className={cn('cf-panel', active && 'cf-panel')}>",
        "      <div className={cls} />",
        "      <div className='cf-card-shell' />",
        "      <div className='cf-card-shell' />",
        "      {/* kanon-ignore-next-line kanon/shadow-ui -- accessible invisible hit target */}",
        "      <button type='button'>Allowed</button>",
        "      {/* kanon-ignore-next-line kanon/shadow-ui */}",
        "      <button type='button'>Missing reason still flagged</button>",
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
    });

    const config = KanonConfigSchema.parse({});
    const result = await scanRepository(repo, config);

    // Undefined token was suppressed with reason; circular @import did not hang
    expect(result.diagnostics.filter((d) => d.ruleId === "kanon/undefined-token")).toEqual([]);

    // `.cf-panel` used 3x via cn() is detected; `.cf-card-shell` was suppressed with reason
    const shadowFps = result.diagnostics
      .filter((d) => d.ruleId === "kanon/shadow-ui")
      .map((d) => d.fingerprint);
    expect(shadowFps).toContain("kanon/shadow-ui::src/styles/global.css::.cf-panel");
    expect(shadowFps).not.toContain("kanon/shadow-ui::src/styles/global.css::.cf-card-shell");

    // Only the second raw <button> (missing `-- reason`) is reported on line 12
    const rawButtonDiag = result.diagnostics.find(
      (d) => d.fingerprint === "kanon/shadow-ui::src/views/Panel.tsx::<button>",
    );
    expect(rawButtonDiag?.locations?.map((l) => ({ file: l.file, line: l.line }))).toEqual([
      { file: "src/views/Panel.tsx", line: 12 },
    ]);
    // Missing-reason directive on line 11 also emits kanon/invalid-ignore
    const invalidIgnore = result.diagnostics.find((d) => d.ruleId === "kanon/invalid-ignore");
    expect(invalidIgnore?.line).toBe(11);
  });

  it("syncs managed and inline DESIGN.md tables so subsequent kanon check passes cleanly", async () => {
    const repo = createFixtureRepo({
      "DESIGN.md": [
        "# Tokens",
        "",
        KANON_TOKENS_START,
        "| Token | Light Value |",
        "| --- | --- |",
        "| `--primary` | `oklch(0.5 0.1 20)` |",
        "| `--removed` | `#ff0000` |",
        KANON_TOKENS_END,
      ].join("\n"),
      "src/styles/global.css":
        ":root { --primary: oklch(0.615 0.195 40); }\n.dark { --primary: oklch(0.75 0.15 40); }",
      "src/App.tsx": "export function App() { return <main className='bg-(--primary)' />; }",
    });

    const config = KanonConfigSchema.parse({});
    const before = await scanRepository(repo, config);
    expect(before.diagnostics.filter((d) => d.ruleId === "kanon/token-drift")).toHaveLength(1);
    expect(before.diagnostics[0]?.fix?.kind).toBe("run-command");
    if (before.diagnostics[0]?.fix?.kind === "run-command") {
      expect(before.diagnostics[0].fix.command).toBe("kanon sync");
    }

    const syncRes = syncDesignDoc(path.join(repo, "DESIGN.md"), before.inventory.cssTokens, {
      boundaryRoot: repo,
    });
    expect(syncRes.mode).toBe("managed-block");
    expect(syncRes.updated).toBe(true);

    // Dark oklch value must be raw CSS text, never LightningCSS AST JSON
    const syncedDoc = readFileSync(path.join(repo, "DESIGN.md"), "utf8");
    expect(syncedDoc).toContain("`oklch(0.75 0.15 40)`");
    expect(syncedDoc).not.toContain('"type":"oklch"');

    // Second sync when already up to date reports updatedCount: 0
    const repeatSync = syncDesignDoc(path.join(repo, "DESIGN.md"), before.inventory.cssTokens, {
      boundaryRoot: repo,
    });
    expect(repeatSync.updated).toBe(false);
    expect(repeatSync.updatedCount).toBe(0);

    const after = await scanRepository(repo, config);
    expect(after.diagnostics).toEqual([]);
  });

  it("blocks path traversal in syncDesignDoc, handles nested :root/.dark and JSONC strings, and rejects empty block-comment reasons", async () => {
    const repo = createFixtureRepo({
      "tsconfig.json": `{
        "compilerOptions": {
          "paths": { "@/*": ["./src/*"], },
          "note": "keep ,} and ,] inside strings intact",
        },
      }`,
      "src/styles/global.css": [
        '@import "/etc/hosts";',
        '@import "./tokens";',
        ":root, :host {",
        "  --bg: oklch(0.98 0.002 75);",
        "  &.dark { --bg: oklch(0.14 0.01 75); }",
        "  --primary: oklch(0.615 0.195 40)",
        "}",
        "@theme inline { --color-missing: var(--never-declared); }",
      ].join("\n"),
      // Directory named `tokens/` alongside `tokens.css` must NOT trigger EISDIR
      "src/styles/tokens/README.md": "dir",
      "src/styles/tokens.css": ":root { --surface: #fafafa; }",
      "src/components/ui/button.tsx": "export function Button() { return null; }",
      "src/components/reexport.ts": 'export { Button } from "@/components/ui/button";',
      "src/views/Edge.tsx": [
        "import { cn } from '@/lib/utils';",
        "export function Edge({ status }: { status: string }) {",
        "  const c = cn(status === 'cf-panel' && ('ok' as string));",
        "  return (",
        "    <div className={c}>",
        "      {/* kanon-ignore-next-line kanon/shadow-ui -- */}",
        "      <button type='button'>Empty reason must still fail</button>",
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
    });

    const discovered = discoverProjectConfig(repo);
    const result = await scanRepository(repo, discovered.config);

    // Path traversal write outside repo must throw
    expect(() =>
      syncDesignDoc(path.resolve(repo, "../outside.md"), result.inventory.cssTokens, {
        initBlock: true,
        boundaryRoot: repo,
      }),
    ).toThrow(/outside repository boundary/i);

    // Nested &.dark inside :root did not corrupt lightValue, and final prop without semicolon parsed cleanly
    const bgToken = result.inventory.cssTokens.find((t) => t.name === "--bg");
    expect(bgToken?.lightValue).toBe("oklch(0.98 0.002 75)");
    expect(bgToken?.darkValue).toBe("oklch(0.14 0.01 75)");
    expect(result.inventory.cssTokens.find((t) => t.name === "--primary")?.lightValue).toBe(
      "oklch(0.615 0.195 40)",
    );
    // Ghost token from @theme var(--never-declared) must NOT be created in cssTokens
    expect(result.inventory.cssTokens.find((t) => t.name === "--never-declared")).toBeUndefined();

    // Re-exported Button counts as used
    expect(result.inventory.primitives.find((p) => p.name === "button")?.usageCount).toBe(1);

    // Empty reason `{/* kanon-ignore-next-line kanon/shadow-ui -- */}` must NOT suppress <button>
    const rawButton = result.diagnostics.find(
      (d) => d.fingerprint === "kanon/shadow-ui::src/views/Edge.tsx::<button>",
    );
    expect(rawButton?.locations?.map((l) => ({ file: l.file, line: l.line }))).toEqual([
      { file: "src/views/Edge.tsx", line: 7 },
    ]);
  });

  it("syncs drifted inline rows without markers and reports missing tokens without deleting prose", async () => {
    const repo = createFixtureRepo({
      "DESIGN.md": [
        "# Brand Guidelines",
        "",
        "| Token | Light Value | Notes |",
        "| --- | --- | --- |",
        "| `--primary` | `oklch(0.5 0.1 20)` | Primary CTA |",
        "| `--legacy-only` | `#ff0000` | Pending removal |",
      ].join("\n"),
      "src/styles/global.css": ":root { --primary: oklch(0.615 0.195 40); }",
      "src/App.tsx": "export function App() { return <main className='bg-(--primary)' />; }",
    });

    const config = KanonConfigSchema.parse({});
    const before = await scanRepository(repo, config);
    expect(before.diagnostics[0]?.fix?.kind).toBe("refactor");

    const syncRes = syncDesignDoc(path.join(repo, "DESIGN.md"), before.inventory.cssTokens);
    expect(syncRes.mode).toBe("inline-rows");
    expect(syncRes.updated).toBe(true);
    expect(syncRes.updatedCount).toBe(1);
    expect(syncRes.remainingMissing).toEqual(["--legacy-only"]);

    const after = await scanRepository(repo, config);
    // Value drift is gone; only the missing token remains flagged
    expect(after.diagnostics).toHaveLength(1);
    expect(after.diagnostics[0]?.items).toEqual(["--legacy-only"]);
  });

  it("enforces watermark baselines so newly drifted tokens and growing occurrence counts fail CI", () => {
    const tokenDrift = {
      ruleId: "kanon/token-drift",
      severity: "error" as const,
      file: "DESIGN.md",
      line: 3,
      fingerprint: "kanon/token-drift::DESIGN.md",
      message: "1 token drifted",
      items: ["--primary"],
    };
    const repeatedArb = {
      ruleId: "kanon/repeated-arbitrary-value",
      severity: "warn" as const,
      file: "src/App.tsx",
      line: 5,
      fingerprint: "kanon/repeated-arbitrary-value::text-[11px]",
      message: "Repeated 5 times",
      locations: [
        { file: "src/App.tsx", line: 5 },
        { file: "src/App.tsx", line: 6 },
        { file: "src/App.tsx", line: 7 },
        { file: "src/App.tsx", line: 8 },
        { file: "src/App.tsx", line: 9 },
      ],
    };
    const shadowPanel = {
      ruleId: "kanon/shadow-ui",
      severity: "warn" as const,
      file: "src/styles/global.css",
      line: 5,
      fingerprint: "kanon/shadow-ui::src/styles/global.css::.cf-panel",
      message: "Shadow",
      locations: [
        { file: "src/App.tsx", line: 2 },
        { file: "src/App.tsx", line: 3 },
        { file: "src/App.tsx", line: 4 },
      ],
    };

    const baseline = createBaseline([tokenDrift, repeatedArb, shadowPanel]);
    expect(baseline.entries.find((e) => e.ruleId === "kanon/token-drift")?.items).toEqual([
      "--primary",
    ]);
    expect(baseline.entries.find((e) => e.ruleId === "kanon/repeated-arbitrary-value")?.count).toBe(
      5,
    );

    const nextRun = [
      {
        ...tokenDrift,
        items: ["--primary", "--new-drift"],
        message: "2 tokens drifted",
      },
      {
        ...repeatedArb,
        locations: [...repeatedArb.locations, { file: "src/App.tsx", line: 10 }],
      },
    ];

    const diff = applyBaseline(nextRun, baseline);
    // Both regressions must be surfaced as active instead of silently swallowed
    expect(diff.active.map((d) => d.fingerprint)).toEqual([
      "kanon/token-drift::DESIGN.md",
      "kanon/repeated-arbitrary-value::text-[11px]",
    ]);
    expect(diff.active[0]?.items).toEqual(["--new-drift"]);
    expect(diff.active[1]?.message).toContain("+1 over baselined 5");
    expect(diff.regressions).toHaveLength(2);
    expect(diff.regressions[0]?.regression).toEqual({ baselined: 1, current: 2, delta: 1 });
    expect(diff.regressions[1]?.regression).toEqual({ baselined: 5, current: 6, delta: 1 });
    // Legacy baseline without `locationKeys` falls back to trailing `delta` occurrence(s)
    expect(diff.active[1]?.newLocations).toEqual([{ file: "src/App.tsx", line: 10 }]);
    expect(diff.resolved.map((e) => e.fingerprint)).toEqual([
      "kanon/shadow-ui::src/styles/global.css::.cf-panel",
    ]);
  });

  it("pinpoints exact newLocations across line shifts using baseline locationKeys", () => {
    const repo = createFixtureRepo({
      "src/App.tsx": [
        "export function App() {",
        "  return (",
        "    <div>",
        '      <span className="text-[11px]">A</span>',
        '      <span className="text-[11px]">B</span>',
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
    });

    const initialDiag = {
      ruleId: "kanon/repeated-arbitrary-value",
      severity: "warn" as const,
      file: "src/App.tsx",
      line: 4,
      fingerprint: "kanon/repeated-arbitrary-value::text-[11px]",
      message: "Repeated 2 times",
      locations: [
        { file: "src/App.tsx", line: 4 },
        { file: "src/App.tsx", line: 5 },
      ],
    };
    const baseline = createBaseline([initialDiag], { rootDir: repo });
    expect(baseline.entries[0]?.locationKeys).toHaveLength(2);

    // Insert header lines (shifting A/B down) AND add a brand-new occurrence NEW_C in the middle
    writeFileSync(
      path.join(repo, "src/App.tsx"),
      [
        "// banner comment line 1",
        "// banner comment line 2",
        "export function App() {",
        "  return (",
        "    <div>",
        '      <span className="text-[11px]">A</span>',
        '      <span className="text-[11px]">NEW_C</span>',
        '      <span className="text-[11px]">B</span>',
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
      "utf8",
    );

    const nextDiag = {
      ...initialDiag,
      line: 6,
      message: "Repeated 3 times",
      locations: [
        { file: "src/App.tsx", line: 6 },
        { file: "src/App.tsx", line: 7 },
        { file: "src/App.tsx", line: 8 },
      ],
    };

    const diff = applyBaseline([nextDiag], baseline, { rootDir: repo });
    expect(diff.regressions).toHaveLength(1);
    expect(diff.regressions[0]?.regression).toEqual({ baselined: 2, current: 3, delta: 1 });
    expect(diff.regressions[0]?.file).toBe("src/App.tsx");
    expect(diff.regressions[0]?.line).toBe(7);
    expect(diff.regressions[0]?.newLocations).toEqual([{ file: "src/App.tsx", line: 7 }]);
  });

  it("renders untruncated semantic-grouped context.md with resolved import paths", async () => {
    const extraTokens = Array.from(
      { length: 45 },
      (_, i) => `  --color-extra-${i + 1}: #111111;`,
    ).join("\n");
    const repo = createFixtureRepo({
      "components.json": JSON.stringify({
        tailwind: { css: "src/styles/global.css" },
        aliases: { ui: "@/components/ui" },
      }),
      "src/styles/global.css": [
        ":root {",
        "  --background: #ffffff;",
        "  --card: #f9f9f9;",
        "  --card-foreground: #111111;",
        "  --font-sans: Inter, sans-serif;",
        "  --radius-md: 8px;",
        "  --custom-motion-ease: cubic-bezier(0.2, 0, 0, 1);",
        extraTokens,
        "}",
        ".dark {",
        "  --background: #0a0a0a;",
        "}",
      ].join("\n"),
      "src/components/ui/card.tsx": [
        "import { cva } from 'class-variance-authority';",
        "export const cardVariants = cva('rounded', {",
        "  variants: {",
        "    tone: { a: '', b: '', c: '', d: '' },",
        "    size: { xs: '', sm: '', md: '', lg: '' },",
        "  },",
        "});",
        "export function Card() { return null; }",
        "export function CardHeader() { return null; }",
        "export function CardTitle() { return null; }",
        "export function CardDescription() { return null; }",
        "export function CardContent() { return null; }",
        "export function CardFooter() { return null; }",
        "export function CardAction() { return null; }",
      ].join("\n"),
      "src/App.tsx":
        "import { Card } from '@/components/ui/card'; export const App = () => <Card />;",
    });

    const { config } = discoverProjectConfig(repo);
    const result = await scanRepository(repo, config);

    expect(result.contextMarkdown).toContain("| `card` | `@/components/ui/card` |");
    // All 8 exports and all 8 variants must appear without the old 6-item cutoff
    expect(result.contextMarkdown).toContain("CardAction");
    expect(result.contextMarkdown).toContain("tone:d");
    // Semantic grouping and zero 40-token truncation
    expect(result.contextMarkdown).toContain("### Surface (");
    expect(result.contextMarkdown).toContain("### Color (");
    expect(result.contextMarkdown).toContain("### Typography (");
    expect(result.contextMarkdown).toContain("### Radius & Spacing (");
    expect(result.contextMarkdown).toContain("### Other (");
    expect(result.contextMarkdown).toContain("`--color-extra-45`");
    expect(result.contextMarkdown).toContain("| `--background` | `#ffffff` | `#0a0a0a` |");
  });

  it("inspects primitives by name or export, CSS tokens with or without --, and suggests alternatives", async () => {
    const repo = createFixtureRepo({
      "components.json": JSON.stringify({
        tailwind: { css: "src/styles/global.css" },
        aliases: { ui: "@/components/ui" },
      }),
      "src/styles/global.css": ":root { --primary: #ff5500; }\n.dark { --primary: #ff8844; }\n",
      "src/components/ui/card.tsx": [
        "export function Card() { return null; }",
        "export function CardHeader() { return null; }",
      ].join("\n"),
      "src/App.tsx": [
        "import { CardHeader } from '@/components/ui/card';",
        "export function App() { return <div className='bg-(--primary)'><CardHeader /></div>; }",
      ].join("\n"),
    });

    const { config } = discoverProjectConfig(repo);
    const { inventory, diagnostics } = await scanRepository(repo, config);

    const byName = inspectTarget(inventory, diagnostics, "card", config);
    expect(byName.kind).toBe("primitive");
    if (byName.kind === "primitive") {
      expect(byName.importPath).toBe("@/components/ui/card");
      expect(byName.usedInFiles).toEqual(["src/App.tsx"]);
    }

    const byExport = inspectTarget(inventory, diagnostics, "CardHeader", config);
    expect(byExport.kind).toBe("primitive");
    if (byExport.kind === "primitive") {
      expect(byExport.primitive.name).toBe("card");
    }

    const byToken = inspectTarget(inventory, diagnostics, "--primary", config);
    expect(byToken.kind).toBe("token");
    if (byToken.kind === "token") {
      expect(byToken.group).toBe("Color");
      expect(byToken.token.lightValue).toBe("#ff5500");
      expect(byToken.token.darkValue).toBe("#ff8844");
      expect(byToken.totalReferences).toBe(1);
    }

    const byBareToken = inspectTarget(inventory, diagnostics, "primary", config);
    expect(byBareToken.kind).toBe("token");

    const missing = inspectTarget(inventory, diagnostics, "prim", config);
    expect(missing.kind).toBe("not-found");
    if (missing.kind === "not-found") {
      expect(missing.suggestions).toContain("--primary");
    }
  });

  it("filters diagnostics with git --changed including untracked files and CSS cross-file impact", async () => {
    const repo = createFixtureRepo({
      "src/styles/global.css": ":root { --primary: #111111; }\n",
      "src/components/ui/button.tsx": "export function Button() { return null; }\n",
      "src/Legacy.tsx": "export function Legacy() { return <button type='button'>Old</button>; }\n",
      "src/Clean.tsx":
        "import { Button } from '@/components/ui/button'; export const Clean = () => <Button />;\n",
    });

    const git = (args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git(["init"]);
    git(["config", "user.email", "test@kanon.dev"]);
    git(["config", "user.name", "Kanon Test"]);
    git(["add", "."]);
    git(["commit", "--no-gpg-sign", "--no-verify", "-m", "initial"]);

    // Add an untracked UI file with an undefined token; Legacy.tsx remains untouched
    writeFileSync(
      path.join(repo, "src/NewView.tsx"),
      "export function NewView() { return <div className='bg-(--ghost)' />; }\n",
      "utf8",
    );

    const config = KanonConfigSchema.parse({});
    const scan = await scanRepository(repo, config);
    const changed = getChangedFiles(repo);
    expect(changed.files).toEqual(["src/NewView.tsx"]);

    const filtered = filterDiagnosticsByChangedFiles(
      scan.diagnostics,
      scan.inventory,
      changed.files,
    );
    expect(filtered.map((d) => `${d.ruleId}:${d.file}`)).toEqual([
      "kanon/undefined-token:src/NewView.tsx",
    ]);

    // Modifying CSS entry propagates to undefined-token even in untouched TSX files
    writeFileSync(path.join(repo, "src/styles/global.css"), ":root {}\n", "utf8");
    writeFileSync(
      path.join(repo, "src/UntouchedRef.tsx"),
      "export function UntouchedRef() { return <div className='bg-(--primary)' />; }\n",
      "utf8",
    );
    git(["add", "src/UntouchedRef.tsx"]);
    git(["commit", "--no-gpg-sign", "--no-verify", "-m", "add ref"]);
    // Keep only global.css modified in working tree
    rmSync(path.join(repo, "src/NewView.tsx"));
    writeFileSync(path.join(repo, "src/styles/global.css"), ":root { --other: #222; }\n", "utf8");

    const scanAfterCss = await scanRepository(repo, config);
    const changedCss = getChangedFiles(repo);
    expect(changedCss.files).toEqual(["src/styles/global.css"]);
    const cssFiltered = filterDiagnosticsByChangedFiles(
      scanAfterCss.diagnostics,
      scanAfterCss.inventory,
      changedCss.files,
    );
    expect(
      cssFiltered.some(
        (d) => d.ruleId === "kanon/undefined-token" && d.file === "src/UntouchedRef.tsx",
      ),
    ).toBe(true);

    // Reject option-like base refs and non-git directories loudly with typed KanonError codes
    try {
      getChangedFiles(repo, "--output=/tmp/evil");
      expect.unreachable("Expected Invalid git base ref error");
    } catch (err) {
      expect(err).toBeInstanceOf(KanonError);
      expect((err as KanonError).code).toBe("KANON_GIT_BAD_REF");
      expect((err as Error).message).toMatch(/Invalid git base ref/i);
    }
    try {
      getChangedFiles(repo, "nonexistent-ref-xyz");
      expect.unreachable("Expected Unknown git base ref error");
    } catch (err) {
      expect(err).toBeInstanceOf(KanonError);
      expect((err as KanonError).code).toBe("KANON_GIT_BAD_REF");
      expect((err as Error).message).toMatch(/Unknown git base ref/i);
    }
    const nonGit = createFixtureRepo({ "a.txt": "hi" });
    try {
      getChangedFiles(nonGit);
      expect.unreachable("Expected Git repository error");
    } catch (err) {
      expect(err).toBeInstanceOf(KanonError);
      expect((err as KanonError).code).toBe("KANON_GIT_NOT_REPO");
      expect((err as Error).message).toMatch(/Git repository/i);
    }
  });

  it("detects sibling tooling and idempotently syncs managed AGENTS.md block within boundary", () => {
    const repo = createFixtureRepo({
      "package.json": JSON.stringify({
        devDependencies: {
          oxlint: "^1.0.0",
          "@shadcn/lint": "^0.1.0",
          tailwindcss: "^4.1.0",
        },
      }),
      "components.json": "{}",
    });

    const tooling = detectProjectTooling(repo);
    expect(tooling).toEqual({
      hasComponentsJson: true,
      hasOxlint: true,
      hasShadcnLint: true,
      hasTailwindV4: true,
      hasAgentsMd: false,
    });

    const agentsPath = path.join(repo, "AGENTS.md");
    const first = syncAgentsDoc(agentsPath, { boundaryRoot: repo });
    expect(first.mode).toBe("created");
    expect(first.updated).toBe(true);
    const createdText = readFileSync(agentsPath, "utf8");
    expect(createdText).toContain(KANON_AGENTS_START);
    expect(createdText).toContain(KANON_AGENTS_END);

    const second = syncAgentsDoc(agentsPath, { boundaryRoot: repo });
    expect(second.mode).toBe("unchanged");
    expect(second.updated).toBe(false);

    // Reject writing outside boundary
    expect(() =>
      syncAgentsDoc(path.join(repo, "..", "outside.md"), { boundaryRoot: repo }),
    ).toThrow(/outside repository boundary/i);

    // Refuse unclosed start markers instead of duplicating and wiping human content
    writeFileSync(
      agentsPath,
      `# AGENTS.md\n\n${KANON_AGENTS_START}\nHuman rules that must never be deleted.\n`,
      "utf8",
    );
    expect(() => syncAgentsDoc(agentsPath, { boundaryRoot: repo })).toThrow(
      /Malformed Kanon markers/i,
    );

    // Ignore markers documented inside Markdown fenced code blocks and append real block cleanly
    writeFileSync(
      agentsPath,
      [
        "# AGENTS.md",
        "",
        "Example markers:",
        "```md",
        KANON_AGENTS_START,
        "example",
        KANON_AGENTS_END,
        "```",
        "",
      ].join("\n"),
      "utf8",
    );
    const afterFence = syncAgentsDoc(agentsPath, { boundaryRoot: repo });
    expect(afterFence.mode).toBe("appended");
    const fencedText = readFileSync(agentsPath, "utf8");
    expect(fencedText).toContain(`\`\`\`md\n${KANON_AGENTS_START}\nexample\n${KANON_AGENTS_END}`);
    expect(fencedText.match(/kanon:agents:start/g)).toHaveLength(2);

    // Do not falsely detect @shadcn/lint from unrelated ignorePatterns mentioning shadcn
    const falsePositiveRepo = createFixtureRepo({
      ".oxlintrc.json": JSON.stringify({ ignorePatterns: ["src/components/shadcn/**"] }),
    });
    expect(detectProjectTooling(falsePositiveRepo).hasShadcnLint).toBe(false);
  });

  it("handles leading ./ in uiDir for nested primitive imports and avoids substring collisions in inspect", async () => {
    expect(
      resolvePrimitiveImportPath("src/components/ui/forms/date-picker.tsx", {
        uiDir: "./src/components/ui",
        uiImportAliases: ["@/components/ui"],
      }),
    ).toBe("@/components/ui/forms/date-picker");

    const repo = createFixtureRepo({
      "src/styles/global.css": ":root { --primary: #ff5500; }\n",
      "src/components/ui/button.tsx": "export function Button() { return null; }\n",
      "src/components/ui/button-group.tsx": "export function ButtonGroup() { return null; }\n",
      "src/App.tsx": [
        "import { Button } from '@/components/ui/button';",
        "export const App = () => <Button className='bg-(--primary) text-(--primary-hover)' />;",
      ].join("\n"),
    });

    const config = KanonConfigSchema.parse({});
    const { inventory, diagnostics } = await scanRepository(repo, config);

    // `--primary-hover` is undefined, NOT `--primary`
    const primaryInspect = inspectTarget(inventory, diagnostics, "--primary", config);
    expect(primaryInspect.kind).toBe("token");
    if (primaryInspect.kind === "token") {
      expect(primaryInspect.relatedDiagnostics).toEqual([]);
    }

    // `button-group` is unused, NOT `button`
    const buttonInspect = inspectTarget(inventory, diagnostics, "button", config);
    expect(buttonInspect.kind).toBe("primitive");
    if (buttonInspect.kind === "primitive") {
      expect(buttonInspect.relatedDiagnostics).toEqual([]);
    }
  });

  it("discovers monorepo workspace CSS, wildcard UI aliases, pnpm catalogs, root DESIGN.md sync, and normalized SARIF URIs", async () => {
    const mono = createFixtureRepo({
      "pnpm-workspace.yaml": [
        "packages:",
        "  - apps/*",
        "  - packages/*",
        "catalog:",
        "  tailwindcss: 4.3.5",
        "",
      ].join("\n"),
      "DESIGN.md": [
        "| Category | Token | Light Value | Dark Value |",
        "| --- | --- | --- | --- |",
        "| Brand | `--primary` | `#000000` | `#222222` |",
        "",
        "```md",
        "| Category | Token | Light Value | Dark Value |",
        "| --- | --- | --- | --- |",
        "| Example | `--fake-doc-example` | `#123456` | `#654321` |",
        "```",
      ].join("\n"),
      "packages/ui/package.json": JSON.stringify({
        name: "@repo/ui",
        exports: { "./components/ui/*": "./src/components/ui/*" },
      }),
      "packages/ui/src/styles/globals.css": [
        ":root { --primary: #ff5500; }",
        ".dark { --primary: #ff8844; }",
      ].join("\n"),
      "packages/ui/src/components/ui/button.tsx": "export function Button() { return null; }\n",
      "packages/ui/src/components/ui/badge.tsx": "export function Badge() { return null; }\n",
      "apps/web/package.json": JSON.stringify({
        name: "web",
        dependencies: { "@repo/ui": "workspace:*", tailwindcss: "catalog:" },
      }),
      "apps/web/components.json": JSON.stringify({
        tailwind: { css: "../../packages/ui/src/styles/globals.css" },
      }),
      "apps/web/tsconfig.json": JSON.stringify({
        compilerOptions: {
          paths: { "@repo/ui/*": ["../../packages/ui/src/*"] },
        },
      }),
      "apps/web/src/Page.tsx": [
        "import { Button } from '@repo/ui/components/ui/button';",
        "export function Page() { return <Button className='bg-(--primary)' />; }",
      ].join("\n"),
    });

    const appDir = path.join(mono, "apps", "web");
    const discovered = discoverProjectConfig(appDir);
    expect(discovered.workspaceRoot).toBe(mono);
    expect(discovered.config.cssEntry).toBe("../../packages/ui/src/styles/globals.css");
    expect(discovered.config.uiDir).toBe("../../packages/ui/src/components/ui");
    expect(discovered.config.uiImportAliases).toContain("@repo/ui/components/ui");
    expect(discovered.config.designDoc).toBe("../../DESIGN.md");

    const tooling = detectProjectTooling(appDir);
    expect(tooling.hasTailwindV4).toBe(true);

    const { inventory, diagnostics } = await scanRepository(appDir, discovered.config);
    // Code-fence example `--fake-doc-example` must be ignored; only `--primary` drifted (both light and dark)
    expect(inventory.docTokens).toHaveLength(1);
    expect(inventory.docTokens[0]?.name).toBe("--primary");
    expect(inventory.docTokens[0]?.darkValue).toBe("#222222");

    const driftDiag = diagnostics.find((d) => d.ruleId === "kanon/token-drift");
    expect(driftDiag?.items).toEqual(["--primary"]);

    // Inspect emits the corrected wildcard alias import path
    const btnInspect = inspectTarget(inventory, diagnostics, "button", discovered.config);
    expect(btnInspect.kind).toBe("primitive");
    if (btnInspect.kind === "primitive") {
      expect(btnInspect.importPath).toBe("@repo/ui/components/ui/button");
    }

    // SARIF normalizes monorepo `../../` paths relative to workspace root
    const sarif = renderSarifReport(
      {
        schemaVersion: CHECK_REPORT_SCHEMA_VERSION,
        tool: { name: "kanon", version: "0.1.0" },
        root: inventory.root,
        durationMs: inventory.durationMs,
        summary: {
          files: inventory.files.length,
          primitivesUsed: 1,
          primitivesTotal: 2,
          cssTokens: inventory.cssTokens.length,
          errors: diagnostics.filter((d) => d.severity === "error").length,
          warnings: diagnostics.filter((d) => d.severity === "warn").length,
          advisories: 0,
        },
        diagnostics,
      },
      { repoRoot: mono },
    );
    const uris = sarif.runs[0]?.results.map(
      (r) => r.locations[0]?.physicalLocation.artifactLocation.uri,
    );
    expect(uris).toContain("DESIGN.md");
    expect(uris).toContain("packages/ui/src/components/ui/badge.tsx");
    expect(uris?.every((u) => u && !u.startsWith(".."))).toBe(true);

    // Syncing root DESIGN.md within workspaceRoot updates both Light and Dark values and leaves code fence untouched
    const syncRes = syncDesignDoc(
      path.resolve(appDir, discovered.config.designDoc),
      inventory.cssTokens,
      {
        boundaryRoot: mono,
      },
    );
    expect(syncRes.updated).toBe(true);
    expect(syncRes.updatedCount).toBe(2);
    const syncedText = readFileSync(path.join(mono, "DESIGN.md"), "utf8");
    expect(syncedText).toContain("| Brand | `--primary` | `#ff5500` | `#ff8844` |");
    expect(syncedText).toContain("| Example | `--fake-doc-example` | `#123456` | `#654321` |");
  });

  it("handles UTF-8 CJK/emoji AST offsets, trailing comments, pure @theme values, @media dark scopes, uiDir tokens, type-only imports, and per-component state-soup", async () => {
    const repo = createFixtureRepo({
      "src/styles/global.css": [
        "@theme {",
        "  --color-brand: oklch(0.65 0.2 250);",
        "}",
        "@theme static {",
        "  --spacing-card: 1.5rem;",
        "}",
        ":root { --surface: #ffffff; }",
        "@media (prefers-color-scheme: dark) {",
        "  :root { --surface: #09090b; }",
        "}",
      ].join("\n"),
      "src/components/ui/button.tsx": [
        "export interface ButtonProps { label: string }",
        "export function Button() {",
        "  return <button className='bg-(--missing-in-primitive) p-(--spacing-card)' />;",
        "}",
      ].join("\n"),
      "src/components/ui/badge.tsx": "export function Badge() { return null; }\n",
      "src/hooks/useFilters.ts": [
        "import { useState } from 'react';",
        "export function useFilters() {",
        "  const [a] = useState(1); const [b] = useState(2); const [c] = useState(3);",
        "  const [d] = useState(4); const [e] = useState(5); const [f] = useState(6);",
        "  return [a, b, c, d, e, f];",
        "}",
      ].join("\n"),
      "src/MultiSmall.tsx": [
        "import { useState } from 'react';",
        "import type { ButtonProps } from '@/components/ui/button';",
        "export function A(_p: ButtonProps) { const [x] = useState(1); return <div>{x}</div>; }",
        "export function B() { const [x] = useState(1); return <div>{x}</div>; }",
        "export function C() { const [x] = useState(1); return <div>{x}</div>; }",
        "export function D() { const [x] = useState(1); return <div>{x}</div>; }",
        "export function E() { const [x] = useState(1); return <div>{x}</div>; }",
      ].join("\n"),
      "src/App.tsx": [
        "import { useState } from 'react';",
        "const title = '欢迎使用 Kanon 🚀✨ 中文多字节测试';",
        "const globPatterns = ['a/*', '*/b']; // legacy var(--dead-comment-token) text-[11px]",
        "export function Dashboard() {",
        "  const [s1] = useState(1); const [s2] = useState(2); const [s3] = useState(3);",
        "  const [s4] = useState(4); const [s5] = useState(5); const [s6] = useState(6);",
        "  // kanon-ignore-next-line kanon/shadow-ui -- intentional native button in widget",
        "  const ignored = <button type='button'>{title}</button>;",
        "  const bad = <button type='button' className='p-(--spacing-card) text-(length:--missing-step)'>{globPatterns.length}</button>;",
        "  document.documentElement.style.setProperty('--dyn-runtime', '12px');",
        "  return <section style={{ gap: 'var(--dyn-runtime)' }}>{ignored}{bad}{s1}{s2}{s3}{s4}{s5}{s6}</section>;",
        "}",
      ].join("\n"),
    });

    const config = KanonConfigSchema.parse({});
    const { inventory, diagnostics } = await scanRepository(repo, config);

    // Pure @theme and @theme static preserve lightValue; @media dark populates darkValue without clobbering lightValue
    const brandTok = inventory.cssTokens.find((t) => t.name === "--color-brand");
    expect(brandTok?.lightValue).toBe("oklch(0.65 0.2 250)");
    expect(brandTok?.themeMapped).toBe(true);
    expect(inventory.cssTokens.find((t) => t.name === "--spacing-card")?.lightValue).toBe("1.5rem");
    const surfaceTok = inventory.cssTokens.find((t) => t.name === "--surface");
    expect(surfaceTok?.lightValue).toBe("#ffffff");
    expect(surfaceTok?.darkValue).toBe("#09090b");

    // `import type { ButtonProps }` must NOT count as runtime usage
    expect(inventory.primitives.find((p) => p.name === "button")?.usageCount).toBe(0);

    // Trailing comment `var(--dead-comment-token)` is stripped, while `--missing-step` and uiDir `--missing-in-primitive` are caught
    const undefTokens = diagnostics
      .filter((d) => d.ruleId === "kanon/undefined-token")
      .map((d) => `${d.file}:${d.fix?.kind === "define-token" ? d.fix.target : ""}`);
    expect(undefTokens).toContain("src/App.tsx:--missing-step");
    expect(undefTokens).toContain("src/components/ui/button.tsx:--missing-in-primitive");
    expect(undefTokens.some((x) => x.includes("--dead-comment-token"))).toBe(false);
    expect(undefTokens.some((x) => x.includes("--dyn-runtime"))).toBe(false);

    // UTF-8 CJK/emoji lines map accurately: line 8 button is ignored, line 9 button is flagged at line 9!
    const rawButtonDiag = diagnostics.find(
      (d) => d.ruleId === "kanon/shadow-ui" && d.file === "src/App.tsx",
    );
    expect(rawButtonDiag?.line).toBe(9);
    expect(rawButtonDiag?.locations?.map((l) => ({ file: l.file, line: l.line }))).toEqual([
      { file: "src/App.tsx", line: 9 },
    ]);

    // Per-component state-soup: flags Dashboard in App.tsx, ignores useFilters.ts and MultiSmall.tsx
    const soupFiles = diagnostics.filter((d) => d.ruleId === "kanon/state-soup").map((d) => d.file);
    expect(soupFiles).toEqual(["src/App.tsx"]);
  });

  it("emits kanon/missing-css-entry for explicitly configured missing CSS, stays graceful on unconfigured non-Tailwind repos, and validates .kanon/assets.json", async () => {
    const nonTailwindRepo = createFixtureRepo({
      "src/App.tsx": "export const App = () => <div>Hello</div>;\n",
    });
    const nonTwScan = await scanRepository(nonTailwindRepo, KanonConfigSchema.parse({}));
    expect(nonTwScan.diagnostics.filter((d) => d.severity === "error")).toEqual([]);

    const brokenConfigRepo = createFixtureRepo({
      ".kanon/config.json": JSON.stringify({ cssEntry: "src/styles/missing.css" }),
      ".kanon/assets.json": JSON.stringify({
        version: 1,
        assets: [
          {
            id: "hero-ok",
            preset: "editorial",
            path: "public/hero.webp",
            purpose: "Hero visual",
            width: 1200,
            height: 800,
            format: "webp",
            anchorHash: "abc123",
            createdAt: "2026-11-30T00:00:00.000Z",
          },
          {
            id: "hero-missing",
            preset: "editorial",
            path: "public/missing.webp",
            purpose: "Missing asset",
            width: 1200,
            height: 800,
            format: "webp",
            anchorHash: "def456",
            createdAt: "2026-11-30T00:00:00.000Z",
          },
        ],
      }),
      "public/hero.webp": "stub",
      "src/App.tsx": "export const App = () => <div />;\n",
    });

    const brokenScan = await scanRepository(
      brokenConfigRepo,
      KanonConfigSchema.parse({ cssEntry: "src/styles/missing.css" }),
    );
    expect(brokenScan.diagnostics.some((d) => d.ruleId === "kanon/missing-css-entry")).toBe(true);
    const brokenAssets = brokenScan.diagnostics.filter((d) => d.ruleId === "kanon/broken-asset");
    expect(brokenAssets).toHaveLength(1);
    expect(brokenAssets[0]?.message).toContain("hero-missing");
  });

  it("recognizes Tailwind arbitrary property defs, next/font variables, uninstalled workspace CSS @imports, and finite Tailwind v4/Base UI built-ins without masking typos", async () => {
    const mono = createFixtureRepo({
      "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n",
      "packages/ui/package.json": JSON.stringify({
        name: "@repo/ui",
        exports: { "./globals.css": "./src/styles/globals.css" },
      }),
      "packages/ui/src/styles/globals.css": ":root { --primary: #ff5500; }\n",
      "apps/web/src/styles/globals.css": [
        '@import "tailwindcss";',
        '@import "@repo/ui/globals.css";',
        ".hero { font-family: var(--font-calsans); color: var(--primary); }",
      ].join("\n"),
      "apps/web/src/layout.tsx": [
        "const calSans = localFont({ src: './cal.woff2', variable: '--font-calsans' });",
        "export const Layout = () => <div className={calSans.variable} />;",
      ].join("\n"),
      "apps/web/src/Calendar.tsx": [
        "export const Calendar = () => (",
        "  <div className='[--cell-size:2rem] w-(--cell-size) rounded-(--radius-2xl) text-(--text-sm) shadow-(--nested-dialogs)'>",
        "    <span className='rounded-(--radius-card-huge) text-(--text-accent-muted) bg-(--color-ghost-surface)' />",
        "  </div>",
        ");",
      ].join("\n"),
    });

    const appDir = path.join(mono, "apps", "web");
    const discovered = discoverProjectConfig(appDir);
    const { inventory, diagnostics } = await scanRepository(appDir, discovered.config);

    // Workspace CSS `@import "@repo/ui/globals.css"` resolved without node_modules
    expect(inventory.cssTokens.some((t) => t.name === "--primary")).toBe(true);

    const undef = diagnostics
      .filter((d) => d.ruleId === "kanon/undefined-token")
      .map((d) => (d.fix?.kind === "define-token" ? d.fix.target : undefined));

    // Valid inline defs & finite Tailwind v4/Base UI built-ins produce zero false positives
    expect(undef).not.toContain("--primary");
    expect(undef).not.toContain("--font-calsans");
    expect(undef).not.toContain("--cell-size");
    expect(undef).not.toContain("--radius-2xl");
    expect(undef).not.toContain("--text-sm");
    expect(undef).not.toContain("--nested-dialogs");

    // Genuine AI-hallucinated semantic tokens are STILL caught as errors
    expect(undef).toContain("--radius-card-huge");
    expect(undef).toContain("--text-accent-muted");
    expect(undef).toContain("--color-ghost-surface");
  });

  it("handles JSX apostrophes, JS regex literals, Astro HTML comments, and descendant CSS selectors without clobbering root tokens", async () => {
    const repo = createFixtureRepo({
      "src/styles/global.css": [
        ":root { --bg: #ffffff; }",
        ".dark { --bg: #09090b; }",
        "html .sidebar { --bg: #f4f4f5; }",
        ".dark .sidebar { --bg: #18181b; }",
      ].join("\n"),
      "src/RegexAndApostrophe.tsx": [
        "const urlRe = /https?:\\/\\//;",
        "const slashStarRe = /a\\/*/;",
        "export function Copy() {",
        "  // legacy var(--comment-after-regex)",
        "  return <p data-r={String(urlRe) + String(slashStarRe)}>Don't forget <span className='bg-(--real-missing)' /></p>;",
        "}",
        "// trailing var(--comment-after-apostrophe)",
      ].join("\n"),
      "src/Widget.astro": [
        "---",
        "// frontmatter var(--ignored-fm-var)",
        "const link = 'https://example.com';",
        "---",
        "<!-- <div class='bg-(--ignored-html-comment)'></div> -->",
        "<a href={link} class='bg-(--bg)'>ok</a>",
      ].join("\n"),
    });

    const config = KanonConfigSchema.parse({});
    const { inventory, diagnostics } = await scanRepository(repo, config);

    // Descendant selectors `html .sidebar` / `.dark .sidebar` must NOT clobber `:root`/`.dark`
    const bgTok = inventory.cssTokens.find((t) => t.name === "--bg");
    expect(bgTok?.lightValue).toBe("#ffffff");
    expect(bgTok?.darkValue).toBe("#09090b");

    // Only `--real-missing` should be flagged; JSX apostrophes, regex literals, and Astro comments stay clean
    const undef = diagnostics
      .filter((d) => d.ruleId === "kanon/undefined-token")
      .map((d) => (d.fix?.kind === "define-token" ? d.fix.target : undefined));
    expect(undef).toEqual(["--real-missing"]);
  });

  it("passes the full audit Appendix B fixture with zero FPs and exact TPs", async () => {
    const repo = createFixtureRepo({
      "components.json": JSON.stringify({
        style: "new-york",
        tailwind: { css: "src/styles/globals.css" },
        aliases: { components: "@/components", ui: "@/components/ui", utils: "@/lib/utils" },
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { jsx: "react-jsx", paths: { "@/*": ["./src/*"] } },
      }),
      "package.json": JSON.stringify({
        name: "fx",
        dependencies: { tailwindcss: "^4.1.0", react: "^19.0.0" },
      }),
      "src/styles/globals.css": [
        '@import "tailwindcss";',
        '@import "./theme.css";',
        ".legacy { color: var(--color-blue-500); padding: var(--spacing); border-radius: var(--radius-lg); font-size: var(--text-sm); }",
      ].join("\n"),
      "src/styles/theme.css": [
        ":root { --primary: oklch(0.2 0 0); --popover: oklch(1 0 0); }",
        "@theme inline { --color-primary: var(--primary); --color-popover: var(--popover); }",
      ].join("\n"),
      "src/components/ui/button.tsx":
        "export function Button(props: any) { return <button {...props} /> }\n",
      "src/components/ui/input.tsx":
        "export function Input(props: any) { return <input {...props} /> }\n",
      "src/components/ui/skeleton.tsx": "export function Skeleton() { return <div /> }\n",
      "src/components/ui/sidebar.tsx": [
        "import { Skeleton } from '@/components/ui/skeleton'",
        "export function Sidebar() { return <Skeleton /> }",
      ].join("\n"),
      "src/app/page.tsx": [
        "import { Button } from '@/components/ui/button'",
        "import { Input } from '@/components/ui/input'",
        "import { Sidebar } from '@/components/ui/sidebar'",
        "const css = `--font-serif: var(--font-serif);`",
        "export default function Page() {",
        "  return (",
        '    <div className="[--rail:20rem] w-(--rail) left-[calc(var(--rail)*2)] bg-[#3b82f6] text-white text-caption p-[18px]">',
        '      <div className="w-(--not-defined-anywhere) bg-(--also-undefined)" />',
        "      <div style={{ color: 'var(--popover-made-up)' }} />",
        '      <form><input type="hidden" name="a" value="1" /><input type="file" /><input type="color" /></form>',
        "      {/* kanon-ignore-next-line kanon/shadow-ui */}",
        "      <button>no reason</button>",
        "      <Button>ok</Button><Input /><Sidebar />{css}",
        "    </div>",
        "  )",
        "}",
      ].join("\n"),
    });

    const discovered = discoverProjectConfig(repo);
    const { inventory, diagnostics } = await scanRepository(repo, discovered.config);

    // Only the 3 genuinely undefined tokens are flagged
    const undefTokens = diagnostics
      .filter((d) => d.ruleId === "kanon/undefined-token")
      .map((d) => d.fingerprint.split("::").at(-1))
      .toSorted();
    expect(undefTokens).toEqual([
      "--also-undefined",
      "--not-defined-anywhere",
      "--popover-made-up",
    ]);

    // undefined-token fix targets src/styles/theme.css (primary token file), not globals.css
    const popoverDiag = diagnostics.find((d) => d.fingerprint.endsWith("::--popover-made-up"));
    expect(popoverDiag?.fix?.kind).toBe("define-token");
    if (popoverDiag?.fix?.kind === "define-token") {
      expect(popoverDiag.fix.file).toBe("src/styles/theme.css");
      expect(popoverDiag.fix.candidates).toContain("--popover");
    }

    // `text-caption` flagged by kanon/undefined-utility
    const undefUtils = diagnostics
      .filter((d) => d.ruleId === "kanon/undefined-utility")
      .map((d) => d.fingerprint.split("::").at(-1));
    expect(undefUtils).toEqual(["text-caption"]);

    // skeleton is imported by sidebar (which is used by page) -> 0 unused-primitive
    expect(diagnostics.filter((d) => d.ruleId === "kanon/unused-primitive")).toEqual([]);
    expect(inventory.primitives.find((p) => p.name === "skeleton")?.usageCount).toBe(1);

    // hidden/file/color inputs skipped; only <button> reported with alias `@/components/ui/button`
    const shadowDiags = diagnostics.filter((d) => d.ruleId === "kanon/shadow-ui");
    expect(shadowDiags).toHaveLength(1);
    expect(shadowDiags[0]?.fingerprint).toBe("kanon/shadow-ui::src/app/page.tsx::<button>");
    expect(shadowDiags[0]?.fix?.kind).toBe("add-import-and-replace");
    if (shadowDiags[0]?.fix?.kind === "add-import-and-replace") {
      expect(shadowDiags[0].fix.import).toEqual({
        source: "@/components/ui/button",
        named: ["Button"],
      });
    }

    // missing-reason ignore emits kanon/invalid-ignore on line 11
    const invalidIgnore = diagnostics.find((d) => d.ruleId === "kanon/invalid-ignore");
    expect(invalidIgnore?.line).toBe(11);
    expect(invalidIgnore?.column).toBeGreaterThanOrEqual(1);

    // every diagnostic and location has 1-based column >= 1
    for (const d of diagnostics) {
      expect(d.column).toBeGreaterThanOrEqual(1);
      for (const loc of d.locations ?? []) {
        expect(loc.column).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("handles Tailwind @theme resets, ChartConfig keys, next/font variables, shiki, non-component uiDir files, and negative cases", async () => {
    const repo = createFixtureRepo({
      "components.json": JSON.stringify({
        tailwind: { css: "src/styles/globals.css" },
        aliases: { ui: "@/components/ui" },
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "@/*": ["./src/*"] } },
      }),
      "src/styles/globals.css": [
        '@import "tailwindcss";',
        "@theme { --color-*: initial; --color-brand: #111; --color-primary: var(--primary); }",
        ":root { --primary: #222; --chart-1: #333; }",
        ".reset-hit { color: var(--color-blue-500); background: var(--color-blue-5000); }",
        ".font-ok { font-family: var(--font-inter); }",
        ".font-bad { font-family: var(--font-nonexistent); }",
        ".shiki { color: var(--shiki-light); background: var(--shiki-dark); }",
      ].join("\n"),
      "src/lib/fonts.ts": [
        "import { Inter } from 'next/font/google';",
        "export const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });",
      ].join("\n"),
      "src/components/ui/_registry.ts": "export const registry = [];\n",
      "src/components/ui/chart.tsx": [
        "export type ChartConfig = Record<string, { label?: string; color?: string }>;",
        "export function ChartContainer(props: any) { return <div {...props} />; }",
      ].join("\n"),
      "src/components/ui/toggle-group.tsx": [
        "export function ToggleGroup(props: any) { return <div {...props} />; }",
        "export function ToggleGroupItem(props: any) { return <button {...props} />; }",
      ].join("\n"),
      "src/components/ui/button.tsx": "export function Button() { return <button />; }\n",
      "src/components/ui/input.tsx": "export function Input() { return <input />; }\n",
      "src/components/ui/unused-card.tsx": "export function UnusedCard() { return <div />; }\n",
      "src/views/ChartView.tsx": [
        "import { useState } from 'react';",
        "import { ChartContainer, type ChartConfig } from '@/components/ui/chart';",
        "import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';",
        "import { Button } from '@/components/ui/button';",
        "import { Input } from '@/components/ui/input';",
        "const chartConfig = { desktop: { label: 'Desktop', color: 'var(--chart-1)' } } satisfies ChartConfig;",
        "export function ChartView({ getInputProps }: { getInputProps: () => Record<string, unknown> }) {",
        "  const [a] = useState(1); const [b] = useState(2); const [c] = useState(3);",
        "  const [d] = useState(4); const [e] = useState(5);",
        "  return (",
        "    <div className='bg-primary text-brand'>",
        "      <ChartContainer config={chartConfig}><div style={{ color: 'var(--color-desktop)', borderColor: 'var(--color-tablet)' }} /></ChartContainer>",
        "      <input {...getInputProps()} />",
        "      <button aria-pressed='true'>Tile</button>",
        "      <ToggleGroup><ToggleGroupItem /></ToggleGroup><Button /><Input />{a}{b}{c}{d}{e}",
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
    });

    const discovered = discoverProjectConfig(repo);
    const { inventory, diagnostics } = await scanRepository(repo, discovered.config);

    // Negative checks:
    // - `--color-blue-500` flagged because `@theme { --color-*: initial; }` reset default colors
    // - `--color-blue-5000` flagged (non-existent)
    // - `--font-inter` passes, `--font-nonexistent` flagged
    // - `--shiki-light` / `--shiki-dark` pass
    // - `--color-desktop` passes (ChartConfig key), `--color-tablet` flagged (missing key)
    const undefTokens = diagnostics
      .filter((d) => d.ruleId === "kanon/undefined-token")
      .map((d) => d.fingerprint.split("::").at(-1))
      .toSorted();
    expect(undefTokens).toEqual([
      "--color-blue-500",
      "--color-blue-5000",
      "--color-tablet",
      "--font-nonexistent",
    ]);

    // `_registry.ts` skipped as non-primitive; unused-card fix is kind="review" without "delete"
    expect(inventory.primitives.map((p) => p.name)).not.toContain("_registry");
    const unusedCard = diagnostics.find((d) => d.fingerprint.endsWith("::unused-card"));
    expect(unusedCard?.fix?.kind).toBe("review");
    expect(unusedCard?.fix?.summary.toLowerCase()).not.toContain("delete");

    // `{...getInputProps()}` skipped; `<button aria-pressed>` suggests `<ToggleGroupItem>`
    const shadowDiags = diagnostics.filter((d) => d.ruleId === "kanon/shadow-ui");
    expect(shadowDiags.map((d) => d.fingerprint)).toEqual([
      "kanon/shadow-ui::src/views/ChartView.tsx::<button>",
    ]);
    expect(shadowDiags[0]?.fix?.kind).toBe("add-import-and-replace");
    if (shadowDiags[0]?.fix?.kind === "add-import-and-replace") {
      expect(shadowDiags[0].fix.replacement).toBe("<ToggleGroupItem>");
      expect(shadowDiags[0].fix.import).toEqual({
        source: "@/components/ui/toggle-group",
        named: ["ToggleGroupItem"],
      });
    }

    // inspect --primary reports utility usages (`bg-primary`)
    const primaryInfo = inspectTarget(inventory, diagnostics, "--primary", discovered.config);
    expect(primaryInfo.kind).toBe("token");
    if (primaryInfo.kind === "token") {
      expect(primaryInfo.totalUtilityUsages).toBeGreaterThan(0);
      expect(primaryInfo.utilityUsages?.utilities).toContain("bg-primary");
    }

    // state-soup uses strict `>` (5 useState hooks does not trigger threshold 5)
    expect(diagnostics.filter((d) => d.ruleId === "kanon/state-soup")).toEqual([]);
  });

  it("keeps SARIF regions valid and pinpoints exact newLocations across baseline regressions and invalid-ignore line shifts", async () => {
    const repo = createFixtureRepo({
      "src/styles/global.css": '@import "tailwindcss";\n:root { --primary: #111; }\n',
      "src/views/List.tsx": [
        "export function List() {",
        "  // kanon-ignore-next-line kanon/shadow-ui",
        "  // kanon-ignore-next-line shadow-ui -- forgot kanon prefix",
        "  return (",
        "    <div>",
        '      <span className="text-[11px]">Old 1</span>',
        '      <span className="text-[11px]">Old 2</span>',
        '      <span className="text-[11px]">Old 3</span>',
        '      <span className="text-[11px]">Old 4</span>',
        '      <span className="text-[11px]">Old 5</span>',
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
    });

    const config = KanonConfigSchema.parse({});
    const before = await scanRepository(repo, config);
    const invalidBefore = before.diagnostics.filter((d) => d.ruleId === "kanon/invalid-ignore");
    expect(invalidBefore).toHaveLength(2);
    expect(invalidBefore.some((d) => d.message.includes("kanon/<rule-id>"))).toBe(true);
    expect(invalidBefore.some((d) => d.message.includes("-- <reason>"))).toBe(true);

    const baseline = createBaseline(before.diagnostics, { rootDir: repo });

    // Prepend 2 lines AND insert a brand-new arbitrary utility ABOVE the 5 frozen lines
    writeFileSync(
      path.join(repo, "src/views/List.tsx"),
      [
        "// line shift 1",
        "// line shift 2",
        "export function List() {",
        "  // kanon-ignore-next-line kanon/shadow-ui",
        "  // kanon-ignore-next-line shadow-ui -- forgot kanon prefix",
        "  return (",
        "    <div>",
        '      <p className="text-[11px]">BRAND NEW TOP</p>',
        '      <span className="text-[11px]">Old 1</span>',
        '      <span className="text-[11px]">Old 2</span>',
        '      <span className="text-[11px]">Old 3</span>',
        '      <span className="text-[11px]">Old 4</span>',
        '      <span className="text-[11px]">Old 5</span>',
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
      "utf8",
    );

    const after = await scanRepository(repo, config);
    const diff = applyBaseline(after.diagnostics, baseline, { rootDir: repo });

    // Both malformed ignores stay frozen across the 2-line shift
    expect(diff.active.filter((d) => d.ruleId === "kanon/invalid-ignore")).toEqual([]);
    expect(diff.baselined.filter((d) => d.ruleId === "kanon/invalid-ignore")).toHaveLength(2);

    // Regression pinpoints exact new line 8 (not legacy line 13) with valid non-inverted endLine/endColumn
    const arbReg = diff.regressions.find((d) => d.ruleId === "kanon/repeated-arbitrary-value");
    expect(arbReg?.line).toBe(8);
    expect(arbReg?.endLine).toBe(8);
    expect((arbReg?.endColumn ?? 0) > (arbReg?.column ?? 0)).toBe(true);
    expect(arbReg?.newLocations?.map((l) => l.line)).toEqual([8]);

    const sarif = renderSarifReport({
      schemaVersion: CHECK_REPORT_SCHEMA_VERSION,
      tool: { name: "kanon", version: "0.1.0" },
      root: repo,
      durationMs: 1,
      summary: {
        files: 1,
        primitivesUsed: 0,
        primitivesTotal: 0,
        cssTokens: 1,
        errors: 0,
        warnings: diff.active.length,
        advisories: 0,
        regressions: diff.regressions.length,
      },
      diagnostics: diff.active,
    });
    const region = sarif.runs[0]?.results[0]?.locations[0]?.physicalLocation.region;
    expect(region?.startLine).toBe(8);
    expect(region?.endLine).toBe(8);
    expect((region?.endColumn ?? 0) > (region?.startColumn ?? 0)).toBe(true);
  });

  it("preserves sibling @theme namespaces, eliminates cva/tv/template/bg-position FPs, tracks uiDir and directional utilities, and honors theme(none)", async () => {
    const repo = createFixtureRepo({
      "components.json": JSON.stringify({
        tailwind: { css: "src/styles/globals.css" },
        aliases: { ui: "@/components/ui" },
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "@/*": ["./src/*"] } },
      }),
      "src/styles/globals.css": [
        '@import "tailwindcss";',
        "@utility text-gradient-* { background-clip: text; }",
        "@theme {",
        "  --font-*: initial;",
        '  --font-sans: "Inter", sans-serif;',
        "  --color-blue-500: initial;",
        "  --color-primary: var(--primary);",
        "}",
        ":root { --primary: #111111; }",
      ].join("\n"),
      "src/components/ui/button.tsx":
        'export function Button() { return <button className="bg-primary text-white" />; }\n',
      "src/views/Demo.tsx": [
        'import { cva } from "class-variance-authority";',
        'import { tv } from "tailwind-variants";',
        'import { Button } from "@/components/ui/button";',
        'const badge = cva("font-bold bg-top-left bg-bottom-right", {',
        '  variants: { kind: { "text-only": "text-primary", "bg-subtle": "bg-primary" } },',
        '  defaultVariants: { kind: "text-only" },',
        '  compoundVariants: [{ kind: "bg-subtle", class: "font-medium" }],',
        "});",
        "const chip = tv({",
        '  base: "border-t-primary ring-offset-primary bg-primary/[0.8]",',
        '  variants: { shape: { "rounded-pill": "rounded-lg" } },',
        '  defaultVariants: { shape: "rounded-pill" },',
        "});",
        "export function Demo({ idx }: { idx: number }) {",
        "  return (",
        "    <div className={`${badge()} ${chip()} bg-chart-${idx} text-gradient-hero text-primry bg-blue-500 bg-missing/[0.8]`}>",
        "      <Button />",
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
    });

    const discovered = discoverProjectConfig(repo);
    const { inventory, diagnostics } = await scanRepository(repo, discovered.config);

    // Only real undefined utilities are flagged (not font-bold, bg-top-left, text-only, bg-subtle, rounded-pill, bg-chart-, or text-gradient-hero)
    const undefUtils = diagnostics
      .filter((d) => d.ruleId === "kanon/undefined-utility")
      .map((d) => d.fingerprint.split("::").at(-1))
      .toSorted();
    expect(undefUtils).toEqual(["bg-blue-500", "bg-missing", "text-primry"]);

    // `text-primry` searches both `--text-*` and `--color-*` and suggests `--color-primary`
    const typoDiag = diagnostics.find((d) => d.fingerprint.endsWith("::text-primry"));
    expect(typoDiag?.fix?.kind).toBe("define-token");
    if (typoDiag?.fix?.kind === "define-token") {
      expect(typoDiag.fix.candidates).toContain("--color-primary");
    }

    // `inspect --primary` includes directional borders, ring-offset, arbitrary opacity, AND uiDir button.tsx
    const primaryInfo = inspectTarget(inventory, diagnostics, "--primary", discovered.config);
    expect(primaryInfo.kind).toBe("token");
    if (primaryInfo.kind === "token") {
      expect(primaryInfo.utilityUsages?.utilities).toEqual(
        expect.arrayContaining([
          "bg-primary",
          "border-t-primary",
          "ring-offset-primary",
          "text-primary",
        ]),
      );
      expect(primaryInfo.utilityUsages?.files.map((f) => f.file)).toContain(
        "src/components/ui/button.tsx",
      );
    }

    // `@import "tailwindcss" theme(none);` omits Tailwind default theme tokens (including `--spacing`)
    const themeNoneRepo = createFixtureRepo({
      "src/styles/global.css": [
        '@import "tailwindcss" theme(none);',
        ".box { padding: var(--spacing); color: var(--color-blue-500); }",
      ].join("\n"),
      "src/App.tsx": "export function App() { return <div />; }\n",
    });
    const themeNoneRes = await scanRepository(themeNoneRepo, KanonConfigSchema.parse({}));
    const missingFromNone = themeNoneRes.diagnostics
      .filter((d) => d.ruleId === "kanon/undefined-token")
      .map((d) => d.fingerprint.split("::").at(-1))
      .toSorted();
    expect(missingFromNone).toEqual(["--color-blue-500", "--spacing"]);
  });

  it("handles emoji UTF-16 masking, exact template/CSS columns, CSS nesting dark media, quoted CSS URLs, comment-only ignores, Base UI button hints, and linear ReDoS", async () => {
    const repo = createFixtureRepo({
      "components.json": JSON.stringify({
        tailwind: { css: "src/styles/global.css" },
        aliases: { ui: "@/components/ui" },
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "@/*": ["./src/*"] } },
      }),
      "src/styles/global.css": [
        ".cf-card { padding: 8px; }",
        '@import "tailwindcss";',
        ":root {",
        "  --surface: #ffffff;",
        '  --bg-pattern: url("data:image/svg+xml;utf8,<svg/>");',
        "  @media (prefers-color-scheme: dark) {",
        "    --surface: #09090b;",
        "  }",
        "}",
      ].join("\n"),
      "src/components/ui/button.tsx": "export function Button() { return <button />; }\n",
      "src/components/ui/tabs.tsx":
        "export function Tabs() { return <div />; }\nexport function TabsTab() { return <button />; }\n",
      "src/components/ui/toggle-group.tsx":
        "export function ToggleGroup() { return <div />; }\nexport function ToggleGroupItem() { return <button />; }\n",
      "src/components/ui/skeleton.tsx": "export function Skeleton() { return <div />; }\n",
      "src/components/ui/sidebar.tsx":
        'import { Skeleton } from "@/components/ui/skeleton";\nexport function Sidebar() { return <Skeleton />; }\n',
      "src/views/EdgeCases.tsx": [
        `const icons = "${"🚀".repeat(25)}";`,
        "// var(--commented-out)",
        "// 🚀🎨✨🔥⚡",
        'const realMissing = "var(--real-missing)";',
        'const literalHelp = "// kanon-ignore-next-line kanon/shadow-ui";',
        `// kanon-ignore ${" ".repeat(3000)} tail`,
        "let idx = 2;",
        "const mathNotToken = icons.length-(--idx);",
        "export function EdgeCases() {",
        "  return (",
        "    <div className={`text-badutil cf-card`}>",
        "      <button type='button'>A</button>",
        "      <button type='button'>B</button>",
        "      <button type='button'>C</button>",
        "      <button data-state='open'>Menu</button>",
        "      {realMissing}{literalHelp}{mathNotToken}",
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
      "src/views/TabsOnly.tsx": [
        "export function TabsOnly() {",
        '  return <button role="tab">Overview</button>;',
        "}",
      ].join("\n"),
    });

    const t0 = performance.now();
    const discovered = discoverProjectConfig(repo);
    const { inventory, diagnostics } = await scanRepository(repo, discovered.config);
    const elapsedMs = performance.now() - t0;

    // Linear-time ignore parser handles 3000-space comment effortlessly without ReDoS
    expect(elapsedMs).toBeLessThan(2000);

    // Emoji UTF-16 masking: commented var is masked, realMissing is caught, math `length-(--idx)` is ignored
    const undefTokens = diagnostics
      .filter((d) => d.ruleId === "kanon/undefined-token")
      .map((d) => ({ tok: d.fingerprint.split("::").at(-1), line: d.line }));
    expect(undefTokens).toEqual([{ tok: "--real-missing", line: 4 }]);

    // TemplateLiteral exact 1-based column (points at `t` in `text-badutil`, col 22, not backtick col 21)
    const badUtil = diagnostics.find((d) => d.fingerprint.endsWith("::text-badutil"));
    expect(badUtil?.line).toBe(11);
    expect(badUtil?.column).toBe(22);

    // LightningCSS `.cf-card` at 1:1 reports column 1 (not off-by-one column 2)
    const cfCard = inventory.customCssClasses.find((c) => c.className === "cf-card");
    expect(cfCard?.line).toBe(1);
    expect(cfCard?.column).toBe(1);

    // CSS Nesting dark media + quoted semicolon data URL preserved intact
    const surfaceTok = inventory.cssTokens.find((t) => t.name === "--surface");
    expect(surfaceTok?.lightValue).toBe("#ffffff");
    expect(surfaceTok?.darkValue).toBe("#09090b");
    const bgPatternTok = inventory.cssTokens.find((t) => t.name === "--bg-pattern");
    expect(bgPatternTok?.lightValue).toBe('url("data:image/svg+xml;utf8,<svg/>")');

    // String literal `"// kanon-ignore-next-line ..."` does NOT produce kanon/invalid-ignore
    const invalidIgnores = diagnostics.filter((d) => d.ruleId === "kanon/invalid-ignore");
    expect(invalidIgnores).toHaveLength(1);
    expect(invalidIgnores[0]?.line).toBe(6);

    // Majority button hint: 3 plain <button> + 1 data-state -> suggests <Button>, not <ToggleGroupItem>
    const edgeButtons = diagnostics.find(
      (d) => d.fingerprint === "kanon/shadow-ui::src/views/EdgeCases.tsx::<button>",
    );
    expect(edgeButtons?.fix?.kind).toBe("add-import-and-replace");
    if (edgeButtons?.fix?.kind === "add-import-and-replace") {
      expect(edgeButtons.fix.replacement).toBe("<Button>");
    }

    // Base UI `TabsTab` export is respected when replacing `<button role="tab">`
    const tabButton = diagnostics.find(
      (d) => d.fingerprint === "kanon/shadow-ui::src/views/TabsOnly.tsx::<button>",
    );
    expect(tabButton?.fix?.kind).toBe("add-import-and-replace");
    if (tabButton?.fix?.kind === "add-import-and-replace") {
      expect(tabButton.fix.replacement).toBe("<TabsTab>");
      expect(tabButton.fix.import.named).toEqual(["TabsTab"]);
    }

    // Unused primitive imported only by another unused primitive does not say "No importers found"
    const unusedSkeleton = diagnostics.find((d) => d.fingerprint.endsWith("::skeleton"));
    expect(unusedSkeleton?.fix?.summary).toContain("Only imported by unused primitive(s)");
  });

  it("enforces workspace containment against CSS traversal, symlink loops, and out-of-repo config.root", async () => {
    const parentDir = mkdtempSync(path.join(os.tmpdir(), "kanon-sec-"));
    tempDirs.push(parentDir);
    writeFileSync(
      path.join(parentDir, "secret.css"),
      ":root { --leaked-outside-token: #ff00ff; }\n",
      "utf8",
    );
    writeFileSync(
      path.join(parentDir, "outside.tsx"),
      'export function Secret() { return <div className="bg-(--leaked-tsx)" />; }\n',
      "utf8",
    );

    const repoDir = path.join(parentDir, "repo");
    mkdirSync(path.join(repoDir, "src/styles"), { recursive: true });
    mkdirSync(path.join(repoDir, "src/views"), { recursive: true });
    writeFileSync(
      path.join(repoDir, "src/styles/global.css"),
      [
        '@import "../../../secret.css";',
        '@import "./l1/styles/global.css";',
        '@import "./l2/styles/global.css";',
        ":root { --local: #111; }",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      path.join(repoDir, "src/views/App.tsx"),
      'export function App() { return <div style={{ color: "var(--local)" }} />; }\n',
      "utf8",
    );

    // Best-effort symlink setup (skipped cleanly on Windows hosts without symlink privileges)
    try {
      symlinkSync("..", path.join(repoDir, "src/styles/l1"), "dir");
      symlinkSync("..", path.join(repoDir, "src/styles/l2"), "dir");
      symlinkSync(
        path.join(parentDir, "outside.tsx"),
        path.join(repoDir, "src/views/linked.tsx"),
        "file",
      );
    } catch {
      // Windows EPERM without Developer Mode
    }

    const res = await scanRepository(repoDir, KanonConfigSchema.parse({}));
    expect(res.inventory.cssTokens.map((t) => t.name)).toEqual(["--local"]);
    expect(res.inventory.cssTokens.map((t) => t.name)).not.toContain("--leaked-outside-token");
    expect(res.inventory.files.map((f) => f.file)).not.toContain("src/views/linked.tsx");

    // Out-of-boundary config.root is rejected loudly with KANON_INVALID_CONFIG
    await expect(scanRepository(repoDir, KanonConfigSchema.parse({ root: ".." }))).rejects.toThrow(
      KanonError,
    );
  });
});
