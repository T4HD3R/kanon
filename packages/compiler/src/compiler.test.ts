import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { KanonConfigSchema, KanonError } from "@kanon-ui/core";
import { describe, expect, it } from "vitest";
import {
  architectWorkspace,
  BLUEPRINT_MAX_UTF8_BYTES,
  compileCanonTokens,
  computeConcentricOuterRadius,
  computeShellStructuralHash,
  contrastRatio,
  detectLegacyTailwindV3Css,
  formatOklchCss,
  generateBlueprintMarkdown,
  isBrownfieldDesignSystem,
  isInSrgbGamut,
  LINEAR_PRECISION_CANON,
  listBuiltinCanons,
  MOBILE_TAB_SHEET_SHELL_TEMPLATE,
  oklchRelativeLuminance,
  oklchToLinearSrgb,
  patchCssEntryWithCanon,
  resolveCanon,
  solveContrastLightness,
  SWISS_EDITORIAL_CANON,
  updateShellLockState,
  verifyLockedShells,
} from "./index.js";

function parseOklchString(css: string): { l: number; c: number; h: number } {
  const m = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(css.trim());
  if (!m?.[1] || !m[2] || !m[3]) {
    throw new Error(`Invalid oklch CSS string: ${css}`);
  }
  return {
    l: Number.parseFloat(m[1]),
    c: Number.parseFloat(m[2]),
    h: Number.parseFloat(m[3]),
  };
}

describe("@kanon-ui/compiler perceptual math, canons, CSS patcher & locked shells", () => {
  it("guarantees WCAG contrast floors across all 4 MIT Canons, 36 hue rotations, and all 5 surfaces without polarity inversion", () => {
    const canons = listBuiltinCanons();
    expect(canons).toHaveLength(4);

    const surfaceNames = ["--background", "--surface-1", "--surface-2", "--popover", "--accent"];

    for (const canon of canons) {
      const [minFgCr, minMutedCr, minUiCr] = canon.colors.minContrast;
      for (let hue = 0; hue < 360; hue += 10) {
        const compiled = compileCanonTokens(canon, { primaryHueOverride: hue });
        const byName = new Map(compiled.tokens.map((t) => [t.name, t]));
        const fg = byName.get("--foreground");
        const mutedFg = byName.get("--muted-foreground");
        const primary = byName.get("--primary");
        const primaryFg = byName.get("--primary-foreground");
        const destructive = byName.get("--destructive");
        const destructiveFg = byName.get("--destructive-foreground");
        expect(fg && mutedFg && primary && primaryFg && destructive && destructiveFg).toBeTruthy();
        if (!fg || !mutedFg || !primary || !primaryFg || !destructive || !destructiveFg) {
          continue;
        }

        const lightPrimary = parseOklchString(primary.light);
        const darkPrimary = parseOklchString(primary.dark);
        const lightPrimaryFg = parseOklchString(primaryFg.light);
        const darkPrimaryFg = parseOklchString(primaryFg.dark);

        // Strict sRGB gamut on formatted 4-decimal OKLCH
        expect(isInSrgbGamut(oklchToLinearSrgb(lightPrimary), 1e-4)).toBe(true);
        expect(isInSrgbGamut(oklchToLinearSrgb(darkPrimary), 1e-4)).toBe(true);

        // Natural polarity: light buttons are rich/deep with crisp white text; dark buttons are lifted/brighter with dark ink
        expect(lightPrimaryFg.l).toBeGreaterThan(0.9);
        expect(darkPrimaryFg.l).toBeLessThan(0.25);
        expect(darkPrimary.l).toBeGreaterThan(lightPrimary.l);

        // Button text contrast >= 4.5:1
        expect(contrastRatio(lightPrimaryFg, lightPrimary)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(darkPrimaryFg, darkPrimary)).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(parseOklchString(destructiveFg.light), parseOklchString(destructive.light)),
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(parseOklchString(destructiveFg.dark), parseOklchString(destructive.dark)),
        ).toBeGreaterThanOrEqual(4.5);

        // Every surface layer (including --popover & --accent) satisfies fg, muted-fg, and primary UI floors
        for (const sName of surfaceNames) {
          const surface = byName.get(sName);
          expect(surface).toBeTruthy();
          if (!surface) continue;
          const sLight = parseOklchString(surface.light);
          const sDark = parseOklchString(surface.dark);
          expect(contrastRatio(parseOklchString(fg.light), sLight)).toBeGreaterThanOrEqual(minFgCr);
          expect(contrastRatio(parseOklchString(fg.dark), sDark)).toBeGreaterThanOrEqual(minFgCr);
          expect(contrastRatio(parseOklchString(mutedFg.light), sLight)).toBeGreaterThanOrEqual(
            minMutedCr,
          );
          expect(contrastRatio(parseOklchString(mutedFg.dark), sDark)).toBeGreaterThanOrEqual(
            minMutedCr,
          );
          expect(contrastRatio(lightPrimary, sLight)).toBeGreaterThanOrEqual(minUiCr);
          expect(contrastRatio(darkPrimary, sDark)).toBeGreaterThanOrEqual(minUiCr);
        }
      }
    }

    // Swiss Editorial emits --font-display without circular --font-sans: var(--font-sans)
    const swissCompiled = compileCanonTokens(SWISS_EDITORIAL_CANON);
    expect(
      swissCompiled.themeInlineEntries.some(
        (e) => e.themeVar === "--font-sans" && e.valueExpr === "var(--kanon-font-sans)",
      ),
    ).toBe(true);
    expect(
      swissCompiled.themeInlineEntries.some(
        (e) => e.themeVar === "--font-display" && e.valueExpr === "var(--kanon-font-display)",
      ),
    ).toBe(true);

    // Edge cases: alpha clamping & near-white bg with direction="lighter" does not reverse downward
    expect(formatOklchCss({ l: 0.5, c: 0.1, h: 240, alpha: -0.5 })).toContain("/ 0)");
    expect(formatOklchCss({ l: 0.5, c: 0.1, h: 240, alpha: 1.5 })).not.toContain("/");
    expect(oklchRelativeLuminance({ l: 0, c: 0, h: 0 })).toBeCloseTo(0, 4);
    expect(computeConcentricOuterRadius(6, 4)).toBe(10);

    const nearWhiteSolved = solveContrastLightness(
      { l: 0.996, c: 0, h: 0 },
      0,
      0.01,
      4.5,
      "lighter",
    );
    expect(contrastRatio(nearWhiteSolved, { l: 0.996, c: 0, h: 0 })).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps Shell AST hash formatting-invariant while catching dead-branch bypass, safe-area removal, and relock cycles", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "kanon-compiler-test-"));
    try {
      const config = KanonConfigSchema.parse({});
      const res = await architectWorkspace({
        cwd: tmpDir,
        workspaceRoot: tmpDir,
        config,
        surface: "desktop-app",
        canonId: "linear-precision",
        intent: "Local SQLite database client",
      });

      expect(Buffer.byteLength(res.blueprintMarkdown, "utf8")).toBeLessThanOrEqual(
        BLUEPRINT_MAX_UTF8_BYTES,
      );
      const shellAbs = path.join(tmpDir, res.shell.entry.file);
      const originalTsx = readFileSync(shellAbs, "utf8");
      const reformattedTsx = originalTsx.replace(/"/g, "'").replace(/\n\n+/g, "\n");
      expect(computeShellStructuralHash(reformattedTsx, shellAbs)).toBe(
        res.shell.entry.structuralAstHash,
      );

      // 1. Dead-branch smuggling (`false && "flex h-dvh ..."`) MUST alter hash AND lose root classes
      const smuggledTsx = originalTsx.replace(/"flex h-dvh[^"]+"/, (match) => `false && ${match}`);
      expect(smuggledTsx).not.toBe(originalTsx);
      writeFileSync(shellAbs, smuggledTsx, "utf8");
      const smuggledViolations = verifyLockedShells(
        tmpDir,
        { version: 1, shells: [res.shell.entry] },
        tmpDir,
      );
      expect(smuggledViolations).toHaveLength(1);
      expect(smuggledViolations[0]?.reason).toContain("h-dvh");

      // 2. Mobile safe-area `pb-[calc(0.75rem+env(safe-area-inset-bottom))]` removal must alter hash
      const mobileSrc = MOBILE_TAB_SHEET_SHELL_TEMPLATE.renderTsxSource("ios-tactile");
      const mobileTampered = mobileSrc.replace(
        "pb-[calc(0.75rem+env(safe-area-inset-bottom))]",
        "",
      );
      expect(computeShellStructuralHash(mobileTampered)).not.toBe(
        computeShellStructuralHash(mobileSrc),
      );

      // 3. Human unlock -> intentional root class edit -> relock updates lockedRootClasses & preserves requiredSlots
      writeFileSync(shellAbs, originalTsx.replace("h-dvh", "min-h-dvh"), "utf8");
      const unlocked = updateShellLockState({
        cwd: tmpDir,
        rootDir: tmpDir,
        workspaceRoot: tmpDir,
        relock: false,
      });
      expect(unlocked[0]?.unlockedByHuman).toBe(true);
      expect(verifyLockedShells(tmpDir, { version: 1, shells: unlocked }, tmpDir)).toHaveLength(0);

      const relocked = updateShellLockState({
        cwd: tmpDir,
        rootDir: tmpDir,
        workspaceRoot: tmpDir,
        relock: true,
      });
      expect(relocked[0]?.unlockedByHuman).toBe(false);
      // Optional slots (Rail, Inspector) must NOT be promoted into requiredSlots on relock
      expect(relocked[0]?.requiredSlots).toEqual(res.shell.entry.requiredSlots);
      // Relocked shell with intentional `min-h-dvh` edit verifies cleanly
      expect(verifyLockedShells(tmpDir, { version: 1, shells: relocked }, tmpDir)).toHaveLength(0);

      // 4. Malicious lock.json pointing outside workspace is rejected
      expect(() =>
        verifyLockedShells(
          tmpDir,
          {
            version: 1,
            shells: [{ ...res.shell.entry, file: "../../../etc/passwd" }],
          },
          tmpDir,
        ),
      ).toThrow(KanonError);

      // 5. restoreShellsOnly restores canonical shell without clobbering custom CSS
      const cssAbs = path.join(tmpDir, config.cssEntry);
      writeFileSync(cssAbs, "/* custom css marker */\n", "utf8");
      await architectWorkspace({
        cwd: tmpDir,
        workspaceRoot: tmpDir,
        config,
        surface: "desktop-app",
        restoreShellsOnly: true,
      });
      expect(readFileSync(cssAbs, "utf8")).toBe("/* custom css marker */\n");
      expect(readFileSync(shellAbs, "utf8")).toContain("h-dvh");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("strips stock blocks cleanly, detects shadcn v3 HSL / OKLCH% brownfield, and enforces blueprint byte budget", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "kanon-css-patcher-test-"));
    try {
      const cssAbs = path.join(tmpDir, "global.css");
      const stockCss = [
        '@import "tailwindcss";',
        ":root { --background: oklch(1 0 0); --foreground: oklch(0.145 0 0); }",
        ".dark { --background: oklch(0.145 0 0); }",
        "@theme inline { --color-background: var(--background); }",
        "@layer base { body { margin: 0; } }",
      ].join("\n");
      writeFileSync(cssAbs, stockCss, "utf8");

      // Works even when CSS file sits directly inside workspaceRoot!
      const replaced = patchCssEntryWithCanon({
        cssAbsPath: cssAbs,
        workspaceRoot: tmpDir,
        canon: LINEAR_PRECISION_CANON,
      });
      expect(replaced.mode).toBe("replaced-stock");
      const afterCss = readFileSync(cssAbs, "utf8");
      expect(afterCss.match(/:root\s*\{/g)).toHaveLength(1);
      expect(afterCss.match(/\.dark\s*\{/g)).toHaveLength(1);
      expect(afterCss.match(/@theme inline\s*\{/g)).toHaveLength(1);
      expect(afterCss).toContain("@layer base { body { margin: 0; } }");

      // Brownfield detection recognizes shadcn v3 bare HSL and percentage OKLCH
      const v3Tokens = Array.from({ length: 14 }, (_, idx) => ({
        name: `--tok-${idx}`,
        file: "global.css",
        line: idx + 1,
        lightValue:
          idx === 0 ? "221.2 83.2% 53.3%" : idx === 1 ? "oklch(62.5% 0.19 250)" : "0 0% 100%",
        themeMapped: true,
      }));
      expect(isBrownfieldDesignSystem(v3Tokens, 5)).toBe(true);

      // Legacy v3 comment ignoring
      expect(detectLegacyTailwindV3Css("/* @tailwind base; */\n@import 'tailwindcss';\n")).toBe(
        false,
      );
      expect(detectLegacyTailwindV3Css("@tailwind base;\n@tailwind utilities;\n")).toBe(true);

      // Blueprint strictly <= BLUEPRINT_MAX_UTF8_BYTES even with long monorepo alias and 20 primitives
      const longPrimitives = Array.from({ length: 20 }, (_, i) => ({
        name: `component-item-${i}`,
        file: `packages/design-system/src/components/ui/component-item-${i}.tsx`,
        line: 1,
        exports: [`VeryLongComponentNameNumber${i}`],
        variants: [],
        usageCount: 1,
      }));
      const bp = generateBlueprintMarkdown({
        config: KanonConfigSchema.parse({
          uiDir: "packages/design-system/src/components/ui",
          uiImportAliases: ["@acme/enterprise-design-system/components/ui"],
        }),
        surface: "desktop-app",
        canon: LINEAR_PRECISION_CANON,
        canonMode: "applied",
        density: "compact",
        topology: "rail-sidebar-canvas-inspector",
        shellTemplate: MOBILE_TAB_SHEET_SHELL_TEMPLATE,
        shellEntry: {
          shellId: "mobile-tab-sheet-shell",
          file: "packages/design-system/src/components/kanon/mobile-tab-sheet-shell.tsx",
          surface: "mobile-app",
          topology: "mobile-tab-sheet-shell" as never,
          canonId: "linear-precision",
          requiredSlots: ["TopBar", "Content", "ThumbTabBar"],
          lockedRootClasses: ["h-dvh"],
          structuralAstHash: "a".repeat(64),
          unlockedByHuman: false,
          lockedAt: "2026-12-08T00:00:00.000Z",
        },
        primitives: longPrimitives,
      });
      expect(Buffer.byteLength(bp, "utf8")).toBeLessThanOrEqual(BLUEPRINT_MAX_UTF8_BYTES);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("resolves built-in and local workspace Canons offline while rejecting invalid or out-of-workspace paths", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "kanon-canon-resolve-"));
    try {
      const builtin = resolveCanon({
        idOrPath: "macos-vibrancy",
        cwd: tmpDir,
        workspaceRoot: tmpDir,
        persistLock: true,
      });
      expect(builtin.id).toBe("macos-vibrancy");
      expect(existsSync(path.join(tmpDir, ".kanon", "canon.json"))).toBe(true);

      const localPath = path.join(tmpDir, "custom-canon.json");
      writeFileSync(
        localPath,
        JSON.stringify({
          ...LINEAR_PRECISION_CANON,
          id: "acme-studio",
          name: "Acme Studio",
          provenance: { source: "local", version: "1.0.0" },
        }),
        "utf8",
      );
      const localCanon = resolveCanon({
        idOrPath: "./custom-canon.json",
        cwd: tmpDir,
        workspaceRoot: tmpDir,
        persistLock: true,
      });
      expect(localCanon.id).toBe("acme-studio");

      // Invalid JSON wraps into KanonError("KANON_INVALID_CANON")
      writeFileSync(path.join(tmpDir, "broken.json"), "{not-json", "utf8");
      expect(() =>
        resolveCanon({
          idOrPath: "./broken.json",
          cwd: tmpDir,
          workspaceRoot: tmpDir,
        }),
      ).toThrow(KanonError);

      // Unknown / out-of-workspace rejected
      expect(() =>
        resolveCanon({
          idOrPath: "../outside.json",
          cwd: tmpDir,
          workspaceRoot: tmpDir,
        }),
      ).toThrow(KanonError);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
