import { describe, expect, it } from "vitest";
import {
  AssetManifestSchema,
  BaselineSchema,
  DiagnosticFixSchema,
  ErrorReportSchema,
  generateReportJsonSchema,
  InvalidIgnoreRecordSchema,
  KANON_PATHS,
  KanonConfigSchema,
  KanonError,
  ReportEnvelopeSchema,
  UiSpecSchema,
  UndefinedUtilityRecordSchema,
} from "./index.js";

describe("@kanon-ui/core schemas", () => {
  it("applies provable-only error defaults for minimal kanon config", () => {
    const parsed = KanonConfigSchema.parse({});
    expect(parsed.version).toBe(1);
    expect(parsed.surface).toBe("workspace");
    expect(parsed.rules.tokenDrift).toBe("error");
    expect(parsed.rules.undefinedToken).toBe("error");
    expect(parsed.rules.missingCssEntry).toBe("error");
    expect(parsed.rules.brokenAsset).toBe("error");
    expect(parsed.rules.shadowUi).toBe("warn");
    expect(parsed.rules.unusedPrimitives).toBe("warn");
    expect(parsed.rules.repeatedArbitraryValues).toBe("warn");
    expect(parsed.rules.godView).toBe("advisory");
    expect(parsed.rules.stateSoup).toBe("advisory");
    expect(KANON_PATHS.baseline).toBe(".kanon/baseline.json");
    expect(KANON_PATHS.cacheDir).toBe(".kanon/.cache");
    expect(KANON_PATHS.reportHtml).toBe(".kanon/.cache/report.html");
    expect("tokens" in KANON_PATHS).toBe(false);
    expect("presetsDir" in KANON_PATHS).toBe(false);
    expect("report" in KANON_PATHS).toBe(false);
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

  it("parses empty asset manifests and baselines cleanly", () => {
    const manifest = AssetManifestSchema.parse({});
    expect(manifest.version).toBe(1);
    expect(manifest.assets).toEqual([]);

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
    expect(schema["$schema"]).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(Array.isArray(schema["anyOf"])).toBe(true);
  });

  it("enforces discriminated-union DiagnosticFixSchema and default rules", () => {
    const parsed = KanonConfigSchema.parse({});
    expect(parsed.rules.undefinedUtility).toBe("error");
    expect(parsed.rules.invalidIgnore).toBe("warn");

    // Rejects prose with spaces in `replace.replacement`
    expect(
      DiagnosticFixSchema.safeParse({
        kind: "replace",
        summary: "Bad prose replacement",
        target: "text-[11px]",
        replacement: "@theme semantic token",
      }).success,
    ).toBe(false);

    // Accepts literal replacement without whitespace
    expect(
      DiagnosticFixSchema.safeParse({
        kind: "add-import-and-replace",
        summary: "Use Button",
        target: "<button>",
        replacement: "<Button>",
        import: { source: "@/components/ui/button", named: ["Button"] },
      }).success,
    ).toBe(true);

    // Accepts define-token with candidates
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

    // Rejects empty path fields and absolute config.root at trust boundary
    expect(KanonConfigSchema.safeParse({ cssEntry: "" }).success).toBe(false);
    expect(KanonConfigSchema.safeParse({ uiDir: "   " }).success).toBe(false);
    expect(KanonConfigSchema.safeParse({ root: "/" }).success).toBe(false);
    expect(KanonConfigSchema.safeParse({ root: "C:\\repo" }).success).toBe(false);
    expect(KanonConfigSchema.safeParse({ root: "apps/web" }).success).toBe(true);

    // Validates candidateTokens and missing-rule invalid ignore reason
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
});
