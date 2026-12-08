import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AssetManifestSchema,
  assertWithinWorkspace,
  atomicWriteFile,
  AutopsyReportSchema,
  BaselineSchema,
  CanonManifestSchema,
  DiagnosticFixSchema,
  ErrorReportSchema,
  generateCanonJsonSchema,
  generateConfigJsonSchema,
  generateReportJsonSchema,
  InvalidIgnoreRecordSchema,
  isWithinWorkspace,
  KANON_PATHS,
  KanonConfigSchema,
  KanonError,
  normalizeSurfaceArchetype,
  ReportEnvelopeSchema,
  ShellLockFileSchema,
  UiSpecSchema,
  UndefinedUtilityRecordSchema,
} from "./index.js";

const EXPECTED_JSON_SCHEMA_URI = [
  "https:",
  "",
  "json-schema.org",
  "draft",
  "2020-12",
  "schema",
].join("/");

describe("@kanon-ui/core schemas", () => {
  it("applies provable-only error defaults for minimal kanon config", () => {
    const parsed = KanonConfigSchema.parse({});
    expect(parsed.version).toBe(1);
    expect(parsed.targetRuntime).toBe("dom-tailwind-v4");
    expect(parsed.surface).toBe("workspace");
    expect(parsed.shellDir).toBe("src/components/kanon");
    expect(parsed.compositeDirs).toEqual(["src/components/shared"]);
    expect(parsed.rules.tokenDrift).toBe("error");
    expect(parsed.rules.undefinedToken).toBe("error");
    expect(parsed.rules.missingCssEntry).toBe("error");
    expect(parsed.rules.brokenAsset).toBe("error");
    expect(parsed.rules.primitiveApiMismatch).toBe("error");
    expect(parsed.rules.shellTamper).toBe("error");
    expect(parsed.rules.surfaceTopologyMismatch).toBe("warn");
    expect(parsed.rules.shadowUi).toBe("warn");
    expect(parsed.rules.nestedCardEntropy).toBe("warn");
    expect(parsed.rules.slopCliche).toBe("warn");
    expect(parsed.rules.typographicEntropy).toBe("warn");
    expect(parsed.rules.missingTabularNums).toBe("warn");
    expect(parsed.rules.darkModeAsymmetry).toBe("warn");
    expect(parsed.rules.darkShadowElevation).toBe("warn");
    expect(parsed.rules.facadeControl).toBe("warn");
    expect(parsed.rules.unusedPrimitives).toBe("warn");
    expect(parsed.rules.repeatedArbitraryValues).toBe("warn");
    expect(parsed.rules.opticalRadiusMismatch).toBe("advisory");
    expect(parsed.rules.godView).toBe("advisory");
    expect(parsed.rules.stateSoup).toBe("advisory");
    expect(KANON_PATHS.baseline).toBe(".kanon/baseline.json");
    expect(KANON_PATHS.canon).toBe(".kanon/canon.json");
    expect(KANON_PATHS.lock).toBe(".kanon/lock.json");
    expect(KANON_PATHS.blueprint).toBe(".kanon/.cache/blueprint.md");
    expect(KANON_PATHS.cacheDir).toBe(".kanon/.cache");
    expect(KANON_PATHS.reportHtml).toBe(".kanon/.cache/report.html");
    expect("tokens" in KANON_PATHS).toBe(false);
    expect("presetsDir" in KANON_PATHS).toBe(false);
    expect("report" in KANON_PATHS).toBe(false);
  });

  it("normalizes both legacy v0.1 surfaces and v2 surface archetypes", () => {
    expect(normalizeSurfaceArchetype("desktop-app")).toBe("desktop-app");
    expect(normalizeSurfaceArchetype("mobile-app")).toBe("mobile-app");
    expect(normalizeSurfaceArchetype("mobile")).toBe("mobile-app");
    expect(normalizeSurfaceArchetype("workspace")).toBe("dense-workspace");
    expect(normalizeSurfaceArchetype("admin")).toBe("dense-workspace");
    expect(normalizeSurfaceArchetype("dense-workspace")).toBe("dense-workspace");
    expect(normalizeSurfaceArchetype("marketing")).toBe("editorial-web");
    expect(normalizeSurfaceArchetype("editorial-web")).toBe("editorial-web");
  });

  it("validates a structured ui spec with component mapping and state matrix", () => {
    const spec = UiSpecSchema.parse({
      id: "search-workbench",
      title: "Search Workbench",
      surface: "workspace",
      reuseMap: [
        {
          region: "query-input",
          action: "reuse",
          component: "InputGroup",
          variants: ["default"],
        },
      ],
      stateMatrix: [
        {
          state: "loading",
          primitive: "Skeleton",
          behavior: "Render 3 rows preserving fixed container height",
        },
        {
          state: "empty",
          primitive: "Empty",
          behavior: "Show zero-match message and reset filter action",
        },
      ],
    });

    expect(spec.id).toBe("search-workbench");
    expect(spec.stateMatrix).toHaveLength(2);
  });

  it("rejects invalid spec ids containing uppercase or spaces", () => {
    const result = UiSpecSchema.safeParse({
      id: "Invalid Spec",
      title: "Bad",
      surface: "admin",
      reuseMap: [{ region: "header", action: "reuse", component: "Card" }],
      stateMatrix: [{ state: "ready", primitive: "Table", behavior: "Show rows" }],
    });
    expect(result.success).toBe(false);
  });

  it("parses empty asset manifests, shell locks, canons, autopsy reports, and baselines cleanly", () => {
    const manifest = AssetManifestSchema.parse({});
    expect(manifest.version).toBe(1);
    expect(manifest.assets).toEqual([]);

    const lock = ShellLockFileSchema.parse({
      shells: [
        {
          shellId: "desktop-window-shell",
          file: "src/components/kanon/desktop-window-shell.tsx",
          surface: "desktop-app",
          topology: "rail-sidebar-canvas-inspector",
          canonId: "linear-precision",
          requiredSlots: ["Titlebar", "Body", "Sidebar", "Canvas", "StatusBar"],
          lockedRootClasses: ["h-dvh", "w-screen", "overflow-hidden"],
          structuralAstHash: "a".repeat(64),
          lockedAt: "2026-12-08T00:00:00.000Z",
        },
      ],
    });
    expect(lock.shells[0]?.unlockedByHuman).toBe(false);

    const canon = CanonManifestSchema.parse({
      id: "linear-precision",
      name: "Linear Precision",
      tagline: "High-density dark-first workspace physics",
      recommendedSurfaces: ["dense-workspace", "desktop-app"],
      defaultTopology: "sidebar-master-detail",
      defaultDensity: "compact",
      defaultColorScheme: "dark-first",
      colors: {
        neutralHue: 264,
        neutralChroma: 0.006,
        primaryHue: 262,
        primaryChroma: 0.175,
        lightSurfaceLadder: [0.985, 0.965, 0.942, 0.995],
        darkSurfaceLadder: [0.135, 0.162, 0.192, 0.22],
        borderLightnessDelta: [0.055, 0.125],
        minContrast: [10.5, 4.8, 3.2],
      },
      typography: {
        fontSans: "Inter, sans-serif",
        fontMono: "JetBrains Mono, monospace",
        baseSizePx: 13,
        scaleRatio: 1.125,
      },
      spatial: {
        controlHeightPx: 28,
        minHitTargetPx: 28,
        baseRadiusPx: 6,
        darkElevationStrategy: "luminance-hairline",
      },
      tasteDirectives: [
        "Use 1px hairline borders and luminance steps.",
        "Anchor actions in compact 28px toolbars.",
        "Enforce tabular-nums on every metric.",
      ],
      bannedPatterns: [
        "No nested Card-in-Card containers.",
        "No marketing hero banners in app routes.",
      ],
      provenance: {
        source: "builtin",
        version: "0.2.0",
      },
    });
    expect(canon.targetRuntime).toBe("dom-tailwind-v4");

    const autopsy = AutopsyReportSchema.parse({
      schemaVersion: 1,
      scannedAt: "2026-12-08T00:00:00.000Z",
      durationMs: 42,
      inferredSurface: "desktop-app",
      detectedLandingPageLeak: true,
      fidelityScore: 48,
      slopIndexPercent: 52,
      grade: "D",
      verdict: "Heavy AI Slop detected",
      pillars: [
        {
          id: "surface-physics",
          label: "Surface Physics",
          weight: 0.25,
          score: 30,
          deductions: [],
        },
        {
          id: "token-elevation",
          label: "Token & Elevation",
          weight: 0.2,
          score: 60,
          deductions: [],
        },
        {
          id: "structural-hygiene",
          label: "Structural Hygiene",
          weight: 0.2,
          score: 45,
          deductions: [],
        },
        {
          id: "typographic-spatial",
          label: "Typographic & Spatial",
          weight: 0.2,
          score: 50,
          deductions: [],
        },
        {
          id: "interaction-honesty",
          label: "Interaction Honesty",
          weight: 0.15,
          score: 65,
          deductions: [],
        },
      ],
      topFindings: [],
      recommendedCommand: "npx kanon-ui equip",
    });
    expect(autopsy.grade).toBe("D");

    const baseline = BaselineSchema.parse({
      updatedAt: "2026-11-29T00:00:00.000Z",
      entries: [
        {
          fingerprint: "kanon/token-drift::DESIGN.md",
          ruleId: "kanon/token-drift",
          file: "DESIGN.md",
          severity: "error",
          items: ["--accent-text", "--primary"],
        },
        {
          fingerprint: "kanon/repeated-arbitrary-value::text-[11px]",
          ruleId: "kanon/repeated-arbitrary-value",
          file: "src/App.tsx",
          severity: "warn",
          count: 5,
        },
      ],
    });
    expect(baseline.version).toBe(1);
    expect(baseline.entries).toHaveLength(2);
    expect(baseline.entries[0]?.items).toEqual(["--accent-text", "--primary"]);
    expect(baseline.entries[1]?.count).toBe(5);
  });

  it("validates KanonError, ErrorReportSchema, failOn defaults, and JSON Schema generation", () => {
    const config = KanonConfigSchema.parse({});
    expect(config.failOn).toEqual(["error"]);

    const cause = new Error("ENOENT");
    const err = new KanonError("KANON_INVALID_CWD", "Missing cwd", {
      hint: "Pass an existing directory.",
      cause,
    });
    expect(err.name).toBe("KanonError");
    expect(err.code).toBe("KANON_INVALID_CWD");
    expect(err.hint).toBe("Pass an existing directory.");
    expect(err.cause).toBe(cause);

    const errorReport = ErrorReportSchema.parse({
      schemaVersion: 1,
      error: {
        code: err.code,
        message: err.message,
        hint: err.hint,
      },
    });
    expect(ReportEnvelopeSchema.parse(errorReport)).toEqual(errorReport);

    const schema = generateReportJsonSchema();
    expect(schema["$schema"]).toBe(EXPECTED_JSON_SCHEMA_URI);
    expect(Array.isArray(schema["anyOf"])).toBe(true);

    const canonSchema = generateCanonJsonSchema();
    expect(canonSchema["$schema"]).toBe(EXPECTED_JSON_SCHEMA_URI);
    const configSchema = generateConfigJsonSchema();
    expect(configSchema["$schema"]).toBe(EXPECTED_JSON_SCHEMA_URI);
  });

  it("enforces discriminated-union DiagnosticFixSchema including v2 shell and unwrap fixes", () => {
    const parsed = KanonConfigSchema.parse({});
    expect(parsed.rules.undefinedUtility).toBe("error");
    expect(parsed.rules.invalidIgnore).toBe("warn");

    expect(
      DiagnosticFixSchema.safeParse({
        kind: "replace",
        summary: "Bad prose replacement",
        target: "text-[11px]",
        replacement: "@theme semantic token",
      }).success,
    ).toBe(false);

    expect(
      DiagnosticFixSchema.safeParse({
        kind: "add-import-and-replace",
        summary: "Use Button",
        target: "<button>",
        replacement: "<Button>",
        import: { source: "@/components/ui/button", named: ["Button"] },
      }).success,
    ).toBe(true);

    expect(
      DiagnosticFixSchema.safeParse({
        kind: "wrap-in-shell",
        summary: "Wrap route in DesktopWindowShell",
        shellId: "desktop-window-shell",
        import: {
          source: "@/components/kanon/desktop-window-shell",
          named: ["DesktopWindowShell"],
        },
        requiredSlots: ["Titlebar", "Body", "Canvas", "StatusBar"],
      }).success,
    ).toBe(true);

    expect(
      DiagnosticFixSchema.safeParse({
        kind: "unwrap-container",
        summary: "Unwrap nested Card",
        outerLine: 12,
        innerLine: 18,
        recommendedSeparator: "hairline-border-b",
      }).success,
    ).toBe(true);

    expect(
      DiagnosticFixSchema.safeParse({
        kind: "define-token",
        summary: "Define token",
        target: "--accent",
        file: "src/styles/theme.css",
        block: ":root",
        candidates: ["--accent-foreground"],
      }).success,
    ).toBe(true);

    expect(KanonConfigSchema.safeParse({ cssEntry: "" }).success).toBe(false);
    expect(KanonConfigSchema.safeParse({ uiDir: "   " }).success).toBe(false);
    expect(KanonConfigSchema.safeParse({ root: "/" }).success).toBe(false);
    expect(KanonConfigSchema.safeParse({ root: "C:\\repo" }).success).toBe(false);
    expect(KanonConfigSchema.safeParse({ root: "apps/web" }).success).toBe(true);

    expect(
      UndefinedUtilityRecordSchema.safeParse({
        utility: "text-primry",
        expectedToken: "--text-primry",
        candidateTokens: ["--text-primry", "--color-primry"],
        namespace: "text",
        file: "src/App.tsx",
        line: 3,
        locations: [{ file: "src/App.tsx", line: 3, column: 10 }],
      }).success,
    ).toBe(true);
    expect(
      InvalidIgnoreRecordSchema.safeParse({
        file: "src/App.tsx",
        line: 5,
        directive: "kanon-ignore-next-line shadow-ui -- reason",
        reason: "missing-rule",
      }).success,
    ).toBe(true);
  });

  it("enforces workspace boundary including root-level atomic writes and dangling symlinks", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "kanon-core-boundary-"));
    const outside = mkdtempSync(path.join(os.tmpdir(), "kanon-core-outside-"));
    try {
      // Writing directly inside workspaceRoot (dir === workspaceRoot) must succeed
      const rootFile = path.join(tmp, "global.css");
      atomicWriteFile(tmp, rootFile, ":root { --bg: #fff; }\n", "root css");
      expect(readFileSync(rootFile, "utf8")).toContain("--bg");

      // Root dir is rejected for file target, allowed when allowRoot: true
      expect(isWithinWorkspace(tmp, tmp)).toBe(false);
      expect(isWithinWorkspace(tmp, tmp, { allowRoot: true })).toBe(true);
      expect(() => assertWithinWorkspace(tmp, path.join(outside, "evil.css"))).toThrow(KanonError);

      // Dangling symlink inside workspace pointing outside must be blocked
      const danglingLink = path.join(tmp, "escape-link");
      symlinkSync(path.join(outside, "nonexistent-target.css"), danglingLink);
      expect(isWithinWorkspace(tmp, danglingLink)).toBe(false);
      expect(() => assertWithinWorkspace(tmp, danglingLink, "symlink")).toThrow(KanonError);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
