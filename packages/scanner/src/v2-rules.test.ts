import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { architectWorkspace } from "@kanon-ui/compiler";
import { KanonConfigSchema } from "@kanon-ui/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  inspectTarget,
  renderAutopsyMarkdown,
  renderAutopsySvg,
  renderAutopsyTerminalCard,
  runAutopsy,
  scanRepository,
  scanRepositoryIncremental,
} from "./index.js";

const tempDirs: string[] = [];

function createFixtureRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kanon-v2-rules-"));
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

describe("@kanon-ui/scanner v2 Surface Topology, Anti-Slop & Autopsy", () => {
  it("produces 0 errors and 0 warnings on a clean architected desktop-app workspace", async () => {
    const repo = createFixtureRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "@/*": ["./src/*"] } },
      }),
      "components.json": JSON.stringify({
        tailwind: { css: "src/styles/global.css" },
        aliases: { ui: "@/components/ui" },
      }),
      "src/styles/global.css": '@import "tailwindcss";\n',
      "src/components/ui/button.tsx": [
        "import * as Slot from '@radix-ui/react-slot';",
        "import { cva } from 'class-variance-authority';",
        "const buttonVariants = cva('inline-flex', { variants: { variant: { default: '', ghost: '' } } });",
        "export function Button(props: { asChild?: boolean; variant?: 'default' | 'ghost'; onClick?: () => void; children?: unknown }) { void Slot; void buttonVariants; return <button {...props} />; }",
      ].join("\n"),
    });

    const initialConfig = KanonConfigSchema.parse({
      surface: "desktop-app",
      canon: "macos-vibrancy",
    });

    const architected = await architectWorkspace({
      cwd: repo,
      workspaceRoot: repo,
      config: initialConfig,
      surface: "desktop-app",
      canonId: "macos-vibrancy",
      intent: "Desktop telemetry monitor",
    });

    writeFileSync(
      path.join(repo, "src/App.tsx"),
      [
        "import { DesktopWindowShell } from '@/components/kanon/desktop-window-shell';",
        "import { Button } from '@/components/ui/button';",
        "export function App({ onRefresh, latencyMs }: { onRefresh: () => void; latencyMs: number }) {",
        "  return (",
        "    <DesktopWindowShell>",
        "      <DesktopWindowShell.Titlebar leading={<span>Monitor</span>} trailing={<Button variant='ghost' onClick={onRefresh}>Sync</Button>} />",
        "      <DesktopWindowShell.Body>",
        "        <DesktopWindowShell.Sidebar>Nav</DesktopWindowShell.Sidebar>",
        "        <DesktopWindowShell.Canvas>",
        "          <div className='p-4 text-sm'>",
        "            <span className='tabular-nums text-2xl'>{latencyMs.toFixed(1)} ms</span>",
        "            <Button asChild><button type='button' onClick={onRefresh}>Composed Child</button></Button>",
        "          </div>",
        "        </DesktopWindowShell.Canvas>",
        "      </DesktopWindowShell.Body>",
        "      <DesktopWindowShell.StatusBar>Ready ⌘K</DesktopWindowShell.StatusBar>",
        "    </DesktopWindowShell>",
        "  );",
        "}",
      ].join("\n"),
      "utf8",
    );

    const scan = await scanRepository(repo, architected.updatedConfig);
    expect(scan.diagnostics).toEqual([]);

    // Inspecting DesktopWindowShell resolves shell record & usage
    const shellInspect = inspectTarget(
      scan.inventory,
      scan.diagnostics,
      "DesktopWindowShell",
      architected.updatedConfig,
    );
    expect(shellInspect.kind).toBe("primitive");
    if (shellInspect.kind === "primitive") {
      expect(shellInspect.primitive.kind).toBe("shell");
      expect(shellInspect.usedInFiles).toEqual(["src/App.tsx"]);
    }

    const autopsy = await runAutopsy(repo, { config: architected.updatedConfig });
    expect(autopsy.fidelityScore).toBeGreaterThanOrEqual(93);
    expect(autopsy.grade).toBe("S");
    expect(autopsy.detectedLandingPageLeak).toBe(false);
  });

  it("detects shell tampering, topology leaks, dialect/variant mismatches, nested cards, slop cliches, tabular-nums, optical radius, dark mode & facade controls", async () => {
    const repo = createFixtureRepo({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "@/*": ["./src/*"] } },
      }),
      "components.json": JSON.stringify({
        tailwind: { css: "src/styles/global.css" },
        aliases: { ui: "@/components/ui" },
      }),
      "src/styles/global.css": [
        '@import "tailwindcss";',
        ":root { --background: #ffffff; --card: #f8fafc; }",
        ".dark { --background: #09090b; }",
        ".dead-btn { padding: 4px; }",
      ].join("\n"),
      "src/components/ui/button.tsx": [
        "import { Button as BaseButton } from '@base-ui-components/react/button';",
        "import { cva } from 'class-variance-authority';",
        "const buttonVariants = cva('inline-flex', { variants: { variant: { default: '', outline: '' } } });",
        "export function Button(props: Record<string, unknown>) { void BaseButton; void buttonVariants; return <button {...props} />; }",
      ].join("\n"),
      "src/components/ui/dialog.tsx": [
        "import * as DialogPrimitive from '@radix-ui/react-dialog';",
        "export function Dialog(props: Record<string, unknown>) { void DialogPrimitive; return <div {...props} />; }",
      ].join("\n"),
      "src/components/ui/card.tsx":
        "export function Card(props: { children?: unknown; className?: string }) { return <div {...props} />; }\n",
    });

    const baseConfig = KanonConfigSchema.parse({
      surface: "desktop-app",
      canon: "linear-precision",
    });
    const architected = await architectWorkspace({
      cwd: repo,
      workspaceRoot: repo,
      config: baseConfig,
      surface: "desktop-app",
      canonId: "linear-precision",
      forceCanon: false,
    });

    // Tamper with locked shell physics (`h-dvh overflow-hidden` -> `min-h-screen`) and add a light-only CSS surface token
    writeFileSync(
      path.join(repo, "src/components/kanon/desktop-window-shell.tsx"),
      "export function DesktopWindowShell({ children }: { children?: unknown }) { return <div className='min-h-screen'>{children}</div>; }\n",
      "utf8",
    );
    writeFileSync(
      path.join(repo, "src/styles/global.css"),
      `${readFileSync(path.join(repo, "src/styles/global.css"), "utf8")}\n:root { --slop-panel: #ffffff; }\n`,
      "utf8",
    );

    // Write a classic AI Slop route file triggering every v2 rule
    mkdirSync(path.join(repo, "src/views"), { recursive: true });
    writeFileSync(
      path.join(repo, "src/views/SlopWorkspace.tsx"),
      [
        "import { Button } from '@/components/ui/button';",
        "import { Card } from '@/components/ui/card';",
        "import { Dialog } from '@/components/ui/dialog';",
        "export function SlopWorkspace({ totalRevenue }: { totalRevenue: number }) {",
        "  return (",
        "    <div className='min-h-screen'>",
        "      <div className='fixed inset-0 z-50 bg-black/60' />",
        "      <div className='absolute blur-3xl rounded-full w-64 h-64 bg-purple-500/30' />",
        "      <section className='py-24 text-center bg-gradient-to-r from-purple-500 to-indigo-600'>",
        "        <h1 className='text-6xl'>Welcome to Desktop SaaS</h1>",
        "        <p className='text-xs'>a</p><p className='text-sm'>b</p><p className='text-lg'>c</p><p className='text-2xl'>$12,450.00</p>",
        "        <Button asChild variant='primary'><span>🚀 Launch Now</span></Button>",
        "        <Button onClick={() => console.log('clicked')}>🔥 Console Only</Button>",
        "        <Button>Unwired Action</Button>",
        "        <a href='#'>Dead Link</a>",
        "        <Dialog render={<div />}>Bad Radix Render</Dialog>",
        "      </section>",
        "      <div className='rounded-lg p-4 border shadow-2xl'>",
        "        <div className='rounded-xl p-4 border'>Nested Box + Bad Radius</div>",
        "      </div>",
        "      <table><tbody><tr><td>{totalRevenue.toFixed(2)}</td></tr></tbody></table>",
        "      <footer className='grid grid-cols-4'>",
        "        <a href='/a'>1</a><a href='/b'>2</a><a href='/c'>3</a><a href='/d'>4</a>",
        "      </footer>",
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
      "utf8",
    );

    const result = await scanRepository(repo, architected.updatedConfig);
    const ruleIds = new Set(result.diagnostics.map((d) => d.ruleId));

    expect(ruleIds).toContain("kanon/shell-tamper");
    expect(ruleIds).toContain("kanon/surface-topology-mismatch");
    expect(ruleIds).toContain("kanon/primitive-api-mismatch");
    expect(ruleIds).toContain("kanon/nested-card-entropy");
    expect(ruleIds).toContain("kanon/slop-cliche");
    expect(ruleIds).toContain("kanon/typographic-entropy");
    expect(ruleIds).toContain("kanon/missing-tabular-nums");
    expect(ruleIds).toContain("kanon/optical-radius-mismatch");
    expect(ruleIds).toContain("kanon/dark-mode-asymmetry");
    expect(ruleIds).toContain("kanon/dark-shadow-elevation");
    expect(ruleIds).toContain("kanon/facade-control");
    expect(ruleIds).toContain("kanon/shadow-ui");

    // Incremental cache reuses unchanged AST records on warm run
    const cold = await scanRepositoryIncremental(repo, architected.updatedConfig);
    expect(cold.cacheMisses).toBeGreaterThan(0);
    const warm = await scanRepositoryIncremental(repo, architected.updatedConfig);
    expect(warm.cacheHits).toBe(1);
    expect(warm.cacheMisses).toBe(0);
    expect(warm.diagnostics.map((d) => d.fingerprint)).toEqual(
      result.diagnostics.map((d) => d.fingerprint),
    );

    // Autopsy scores heavy slop accurately and renders XSS-safe SVG
    const autopsy = await runAutopsy(repo, { config: architected.updatedConfig });
    expect(autopsy.detectedLandingPageLeak).toBe(true);
    expect(autopsy.fidelityScore).toBeLessThan(65);
    expect(["D", "F", "C"]).toContain(autopsy.grade);

    const term = renderAutopsyTerminalCard(autopsy);
    expect(term).toContain("KANON AUTOPSY");
    const md = renderAutopsyMarkdown(autopsy);
    expect(md).toContain("| **Surface Physics** |");
    const svg = renderAutopsySvg({
      ...autopsy,
      verdict: 'Attempted <script>alert("xss")</script> injection',
    });
    expect(svg).toContain("<svg");
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;");
  });

  it("achieves >= 92% recall across 35 mutated AI Slop snippets and 0% false-positive errors across 15 clean golden snippets", async () => {
    const slopSnippets: ReadonlyArray<{
      name: string;
      surface: "desktop-app" | "mobile-app" | "dense-workspace";
      code: string;
      expectedRule: string;
    }> = [
      // 1-6: Surface Topology Leaks
      {
        name: "hero-1",
        surface: "desktop-app",
        expectedRule: "kanon/surface-topology-mismatch",
        code: "export function V() { return <section className='py-24 text-center'><h1 className='text-5xl'>SaaS</h1></section>; }",
      },
      {
        name: "hero-2",
        surface: "dense-workspace",
        expectedRule: "kanon/surface-topology-mismatch",
        code: "export function V() { return <div className='py-32'><div className='text-center'><h1 className='text-6xl'>Hero</h1></div></div>; }",
      },
      {
        name: "hero-3",
        surface: "mobile-app",
        expectedRule: "kanon/surface-topology-mismatch",
        code: "export function V() { return <header className='pt-24 text-center'><h2 className='text-4xl'>Download</h2></header>; }",
      },
      {
        name: "footer-4",
        surface: "desktop-app",
        expectedRule: "kanon/surface-topology-mismatch",
        code: "export function V() { return <footer className='grid grid-cols-4'><a href='/1'>1</a><a href='/2'>2</a><a href='/3'>3</a><a href='/4'>4</a></footer>; }",
      },
      {
        name: "mobile-table-5",
        surface: "mobile-app",
        expectedRule: "kanon/surface-topology-mismatch",
        code: "export function V() { return <table><thead><tr><th>A</th><th>B</th><th>C</th><th>D</th><th>E</th></tr></thead></table>; }",
      },
      {
        name: "mobile-table-6",
        surface: "mobile-app",
        expectedRule: "kanon/surface-topology-mismatch",
        code: "export function V() { return <table><thead><tr><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th><th>6</th></tr></thead></table>; }",
      },
      // 7-12: Slop Cliches (gradients, orbs, emoji chrome)
      {
        name: "grad-7",
        surface: "desktop-app",
        expectedRule: "kanon/slop-cliche",
        code: "export function V() { return <div className='bg-gradient-to-r from-purple-500 to-indigo-600'>AI</div>; }",
      },
      {
        name: "grad-8",
        surface: "dense-workspace",
        expectedRule: "kanon/slop-cliche",
        code: "export function V() { return <div className='bg-gradient-to-br from-violet-600 via-fuchsia-500 to-indigo-500'>AI</div>; }",
      },
      {
        name: "orb-9",
        surface: "desktop-app",
        expectedRule: "kanon/slop-cliche",
        code: "export function V() { return <div className='absolute rounded-full blur-3xl w-72 h-72 opacity-30' />; }",
      },
      {
        name: "orb-10",
        surface: "mobile-app",
        expectedRule: "kanon/slop-cliche",
        code: "export function V() { return <span className='absolute rounded-full blur-2xl inset-4' />; }",
      },
      {
        name: "emoji-11",
        surface: "desktop-app",
        expectedRule: "kanon/slop-cliche",
        code: "import { Button } from '@/components/ui/button'; export function V({ go }: { go: () => void }) { return <Button onClick={go}>🚀 Deploy</Button>; }",
      },
      {
        name: "emoji-12",
        surface: "dense-workspace",
        expectedRule: "kanon/slop-cliche",
        code: "export function V() { return <nav>✨ Settings</nav>; }",
      },
      // 13-17: Nested Card Entropy (Box-in-Box)
      {
        name: "box-13",
        surface: "dense-workspace",
        expectedRule: "kanon/nested-card-entropy",
        code: "import { Card } from '@/components/ui/card'; export function V() { return <Card><Card>Inner</Card></Card>; }",
      },
      {
        name: "box-14",
        surface: "desktop-app",
        expectedRule: "kanon/nested-card-entropy",
        code: "export function V() { return <div className='border rounded-xl p-6'><div className='border rounded-lg p-4'>Inner</div></div>; }",
      },
      {
        name: "box-15",
        surface: "mobile-app",
        expectedRule: "kanon/nested-card-entropy",
        code: "import { Card } from '@/components/ui/card'; export function V() { return <Card><div className='border border-border rounded-lg p-3'>Inner</div></Card>; }",
      },
      {
        name: "box-16",
        surface: "dense-workspace",
        expectedRule: "kanon/nested-card-entropy",
        code: "export function V() { return <section className='ring-1 rounded-2xl p-5'><article className='border rounded-md p-3'>Inner</article></section>; }",
      },
      {
        name: "box-17",
        surface: "desktop-app",
        expectedRule: "kanon/nested-card-entropy",
        code: "export function V() { return <aside className='border rounded-lg px-4 py-4'><div className='border rounded-lg p-4'>Inner</div></aside>; }",
      },
      // 18-23: Facade Controls
      {
        name: "facade-18",
        surface: "desktop-app",
        expectedRule: "kanon/facade-control",
        code: "import { Button } from '@/components/ui/button'; export function V() { return <Button onClick={() => {}}>Save</Button>; }",
      },
      {
        name: "facade-19",
        surface: "desktop-app",
        expectedRule: "kanon/facade-control",
        code: "import { Button } from '@/components/ui/button'; export function V() { return <Button onClick={() => console.log('todo')}>Save</Button>; }",
      },
      {
        name: "facade-20",
        surface: "dense-workspace",
        expectedRule: "kanon/facade-control",
        code: "import { Button } from '@/components/ui/button'; export function V() { return <Button onClick={() => alert('hi')}>Alert</Button>; }",
      },
      {
        name: "facade-21",
        surface: "mobile-app",
        expectedRule: "kanon/facade-control",
        code: "import { Button } from '@/components/ui/button'; export function V() { return <Button>Create Project</Button>; }",
      },
      {
        name: "facade-22",
        surface: "dense-workspace",
        expectedRule: "kanon/facade-control",
        code: "export function V() { return <a href='#'>View Details</a>; }",
      },
      {
        name: "facade-23",
        surface: "desktop-app",
        expectedRule: "kanon/facade-control",
        code: "export function V() { return <form onSubmit={(e) => { e.preventDefault(); }}><button type='submit'>Go</button></form>; }",
      },
      // 24-27: Typographic Entropy & Tabular Nums
      {
        name: "typo-24",
        surface: "dense-workspace",
        expectedRule: "kanon/typographic-entropy",
        code: "export function V() { return <div><span className='text-xs'>1</span><span className='text-sm'>2</span><span className='text-base'>3</span><span className='text-lg'>4</span><span className='text-2xl'>5</span></div>; }",
      },
      {
        name: "typo-25",
        surface: "desktop-app",
        expectedRule: "kanon/typographic-entropy",
        code: "export const V = () => <div><p className='text-[11px]'>1</p><p className='text-xs'>2</p><p className='text-sm'>3</p><p className='text-xl'>4</p><p className='text-3xl'>5</p></div>;",
      },
      {
        name: "tabnum-26",
        surface: "dense-workspace",
        expectedRule: "kanon/missing-tabular-nums",
        code: "export function V({ totalAmount }: { totalAmount: number }) { return <table><tbody><tr><td>{totalAmount}</td></tr></tbody></table>; }",
      },
      {
        name: "tabnum-27",
        surface: "desktop-app",
        expectedRule: "kanon/missing-tabular-nums",
        code: "export function V() { return <div className='text-3xl'>$94,210.55</div>; }",
      },
      // 28-31: Optical Radius & Dark Shadow
      {
        name: "radius-28",
        surface: "desktop-app",
        expectedRule: "kanon/optical-radius-mismatch",
        code: "export function V() { return <div className='rounded-lg p-4'><div className='rounded-xl'>Bad</div></div>; }",
      },
      {
        name: "radius-29",
        surface: "mobile-app",
        expectedRule: "kanon/optical-radius-mismatch",
        code: "export function V() { return <div className='rounded-xl p-3'><section className='rounded-2xl'>Bad</section></div>; }",
      },
      {
        name: "shadow-30",
        surface: "desktop-app",
        expectedRule: "kanon/dark-shadow-elevation",
        code: "export function V() { return <div className='shadow-2xl p-4'>Muddy dark halo</div>; }",
      },
      {
        name: "shadow-31",
        surface: "dense-workspace",
        expectedRule: "kanon/dark-shadow-elevation",
        code: "export function V() { return <section className='shadow-xl p-3'>Muddy</section>; }",
      },
      // 32-35: Primitive API Mismatch & Raw Modal Overlay
      {
        name: "prim-32",
        surface: "desktop-app",
        expectedRule: "kanon/primitive-api-mismatch",
        code: "import { Button } from '@/components/ui/button'; export function V({ go }: { go: () => void }) { return <Button variant='nonexistent' onClick={go}>Bad</Button>; }",
      },
      {
        name: "prim-33",
        surface: "desktop-app",
        expectedRule: "kanon/primitive-api-mismatch",
        code: "import { Button } from '@/components/ui/button'; export function V() { return <Button asChild><span>BaseUI no asChild</span></Button>; }",
      },
      {
        name: "prim-34",
        surface: "desktop-app",
        expectedRule: "kanon/primitive-api-mismatch",
        code: "import { Dialog } from '@/components/ui/dialog'; export function V() { return <Dialog render={<section />}>Radix no render</Dialog>; }",
      },
      {
        name: "overlay-35",
        surface: "desktop-app",
        expectedRule: "kanon/shadow-ui",
        code: "export function V() { return <div className='fixed inset-0 z-50 bg-black/50'>Modal</div>; }",
      },
    ];

    const slopHits = await Promise.all(
      slopSnippets.map(async (item) => {
        const repo = createFixtureRepo({
          "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
          "src/styles/global.css":
            '@import "tailwindcss";\n:root { --primary: #111; }\n.dark { --primary: #eee; }\n',
          "src/components/ui/button.tsx": [
            "import { Button as B } from '@base-ui-components/react/button';",
            "import { cva } from 'class-variance-authority';",
            "const v = cva('btn', { variants: { variant: { default: '', ghost: '' } } });",
            "export function Button(props: Record<string, unknown>) { void B; return <button className={v()} {...props} />; }",
          ].join("\n"),
          "src/components/ui/card.tsx":
            "export function Card(props: Record<string, unknown>) { return <div {...props} />; }\n",
          "src/components/ui/dialog.tsx":
            "import * as D from '@radix-ui/react-dialog'; export function Dialog(props: Record<string, unknown>) { void D; return <div {...props} />; }\n",
          "src/views/Case.tsx": item.code,
        });
        const cfg = KanonConfigSchema.parse({ surface: item.surface });
        const res = await scanRepository(repo, cfg);
        return res.diagnostics.some((d) => d.ruleId === item.expectedRule);
      }),
    );
    const detectedCount = slopHits.filter(Boolean).length;

    const recall = detectedCount / slopSnippets.length;
    expect(recall).toBeGreaterThanOrEqual(0.92);
    expect(detectedCount).toBe(35);

    // 15 Golden Clean snippets -> 0 error diagnostics across all 15
    const goldenSnippets: readonly string[] = [
      "import { Button } from '@/components/ui/button'; export function G1({ onSave }: { onSave: () => void }) { return <Button variant='default' onClick={onSave}>Save</Button>; }",
      "import { Button } from '@/components/ui/button'; export function G2({ onSave }: { onSave: () => void }) { return <Button variant='ghost' onClick={onSave}>⌘K Command</Button>; }",
      "import { Card } from '@/components/ui/card'; export function G3() { return <Card><div className='border-b py-3'>Hairline section</div></Card>; }",
      "export function G4({ latency }: { latency: number }) { return <table className='tabular-nums'><tbody><tr><td>{latency.toFixed(1)}</td></tr></tbody></table>; }",
      "export function G5() { return <div className='rounded-2xl p-3'><div className='rounded-lg'>Concentric</div></div>; }",
      "export function G6() { return <div className='rounded-xl p-4'><span className='rounded-full px-2'>Pill exempt</span></div>; }",
      "export function G7() { return <div className='shadow-xl dark:shadow-none p-4'>Adaptive elevation</div>; }",
      "export function G8() { return <div className='fixed z-50 shadow-2xl p-4'>Floating popover exempt</div>; }",
      "import { Button } from '@/components/ui/button'; export function G9() { return <form><Button>Submit inside form</Button></form>; }",
      "import { Button } from '@/components/ui/button'; export function G10() { return <Button disabled>Unavailable</Button>; }",
      "import { Button } from '@/components/ui/button'; export function G11() { return <Button render={<a href='/docs' />}>Docs</Button>; }",
      "import { Dialog, DialogTrigger } from '@/components/ui/dialog'; export function G12() { return <Dialog><DialogTrigger asChild><button type='button'>Open</button></DialogTrigger></Dialog>; }",
      "export function G13() { return <div className='hidden md:block'><table><thead><tr><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th></tr></thead></table></div>; }",
      "export function G14() { return <div><h1 className='text-xl'>Title</h1><p className='text-sm'>Body</p><span className='text-xs'>Meta</span></div>; }",
      "export function G15() { return <a href='/settings'>Settings →</a>; }",
    ];

    const goldenResults = await Promise.all(
      goldenSnippets.map(async (code) => {
        const repo = createFixtureRepo({
          "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
          "src/styles/global.css":
            '@import "tailwindcss";\n:root { --primary: #111; }\n.dark { --primary: #eee; }\n',
          "src/components/ui/button.tsx": [
            "import { Button as B } from '@base-ui-components/react/button';",
            "import { cva } from 'class-variance-authority';",
            "const v = cva('btn', { variants: { variant: { default: '', ghost: '' } } });",
            "export function Button(props: Record<string, unknown>) { void B; return <button className={v()} {...props} />; }",
          ].join("\n"),
          "src/components/ui/card.tsx":
            "export function Card(props: Record<string, unknown>) { return <div {...props} />; }\n",
          "src/components/ui/dialog.tsx": [
            "import * as D from '@radix-ui/react-dialog';",
            "export function Dialog(props: Record<string, unknown>) { void D; return <div {...props} />; }",
            "export function DialogTrigger(props: Record<string, unknown>) { return <div {...props} />; }",
          ].join("\n"),
          "src/views/Golden.tsx": code,
        });
        const cfg = KanonConfigSchema.parse({ surface: "desktop-app" });
        const res = await scanRepository(repo, cfg);
        return res.diagnostics.filter((d) => d.ruleId !== "kanon/unused-primitive");
      }),
    );
    for (const nonUnusedWarningsOrErrors of goldenResults) {
      expect(nonUnusedWarningsOrErrors).toEqual([]);
    }
  });

  it("prevents real-world FPs (Sidebar variant, row.items, stopPropagation, <a><Button>, responsive text, hairline dividers, compositeDirs) and keeps fingerprints line-stable", async () => {
    const repo = createFixtureRepo({
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
      "src/styles/global.css":
        '@import "tailwindcss";\n:root { --background: #ffffff; --primary: #2563eb; }\n.dark { --background: #09090b; --primary: #60a5fa; }\n',
      "src/components/ui/button.tsx": [
        "import { cva } from 'class-variance-authority';",
        "const buttonVariants = cva('btn', { variants: { variant: { default: '', outline: '' } } });",
        "export function Button(props: Record<string, unknown>) { return <button className={buttonVariants()} {...props} />; }",
      ].join("\n"),
      "src/components/ui/card.tsx":
        "export function Card(props: Record<string, unknown>) { return <div {...props} />; }\n",
      "src/components/ui/sidebar.tsx": [
        "import { cva } from 'class-variance-authority';",
        "const sidebarMenuButtonVariants = cva('item', { variants: { variant: { default: '', outline: '' } } });",
        "export function Sidebar({ variant = 'sidebar', children }: { variant?: 'sidebar' | 'floating' | 'inset'; children?: unknown }) { return <aside data-variant={variant}>{children}</aside>; }",
        "export function SidebarMenuButton(props: { variant?: 'default' | 'outline'; children?: unknown }) { return <button className={sidebarMenuButtonVariants({ variant: props.variant })}>{props.children}</button>; }",
      ].join("\n"),
      "src/components/shared/Toolbar.tsx": [
        "import { Button } from '@/components/ui/button';",
        "export function Toolbar({ onRun }: { onRun: () => void }) { return <Button variant='outline' onClick={onRun}>Run</Button>; }",
      ].join("\n"),
      "src/App.tsx": [
        "import { Button } from '@/components/ui/button';",
        "import { Card } from '@/components/ui/card';",
        "import { Sidebar, SidebarMenuButton } from '@/components/ui/sidebar';",
        "import { Toolbar } from '@/components/shared/Toolbar';",
        "export function App({ row, onRun }: { row: { items: string; account: string; teams: string; params: string }; onRun: () => void }) {",
        "  return (",
        "    <Sidebar variant='inset'>",
        "      <SidebarMenuButton variant='outline'>Home</SidebarMenuButton>",
        "      <Toolbar onRun={onRun} />",
        "      <h1 className='text-2xl sm:text-3xl md:text-4xl lg:text-5xl xl:text-6xl'>Title</h1>",
        "      <div onClick={(e) => e.stopPropagation()}>",
        "        <a href='https://example.com'><Button>Docs</Button></a>",
        "      </div>",
        "      <Card header={<Card>Prop card not child</Card>}>",
        "        <div className='border-b border-zinc-200 rounded-lg p-4'>Hairline section</div>",
        "      </Card>",
        "      <table><tbody><tr><td>{row.items}</td><td>{row.account}</td><td>{row.teams}</td><td>{row.params}</td></tr></tbody></table>",
        "    </Sidebar>",
        "  );",
        "}",
      ].join("\n"),
    });

    const cfg = KanonConfigSchema.parse({ surface: "dense-workspace" });
    const res = await scanRepository(repo, cfg);
    expect(res.diagnostics).toEqual([]);
    // Primitive used only via `src/components/shared/Toolbar.tsx` must count as used
    const btnPrim = res.inventory.primitives.find((p) => p.name === "button");
    expect(btnPrim?.usageCount).toBeGreaterThanOrEqual(1);

    // Real mismatch on SidebarMenuButton IS still caught as error
    writeFileSync(
      path.join(repo, "src/BadVariant.tsx"),
      "import { SidebarMenuButton } from '@/components/ui/sidebar';\nexport const Bad = () => <SidebarMenuButton variant='neon'>Bad</SidebarMenuButton>;\n",
      "utf8",
    );
    const badRes = await scanRepository(repo, cfg);
    expect(
      badRes.diagnostics.some(
        (d) => d.ruleId === "kanon/primitive-api-mismatch" && d.severity === "error",
      ),
    ).toBe(true);

    // Line-shift stability for surface-topology-mismatch fingerprint (no `::L<n>`)
    writeFileSync(
      path.join(repo, "src/Hero.tsx"),
      "export function Hero() { return <section className='py-24'><div className='text-center'><h1 className='text-5xl'>Big</h1></div></section>; }\n",
      "utf8",
    );
    const heroRes1 = await scanRepository(repo, cfg);
    const fp1 = heroRes1.diagnostics.find(
      (d) => d.ruleId === "kanon/surface-topology-mismatch",
    )?.fingerprint;
    expect(fp1).toBe("kanon/surface-topology-mismatch::src/Hero.tsx::hero-leak");

    writeFileSync(
      path.join(repo, "src/Hero.tsx"),
      "// added comment\n\nexport function Hero() { return <section className='py-24'><div className='text-center'><h1 className='text-5xl'>Big</h1></div></section>; }\n",
      "utf8",
    );
    const heroRes2 = await scanRepository(repo, cfg);
    const fp2 = heroRes2.diagnostics.find(
      (d) => d.ruleId === "kanon/surface-topology-mismatch",
    )?.fingerprint;
    expect(fp2).toBe(fp1);
  });
});
