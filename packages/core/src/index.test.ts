import { describe, expect, it } from "vitest";
import { AssetManifestSchema, KANON_PATHS, KanonConfigSchema, UiSpecSchema } from "./index.js";

describe("@kanon/core schemas", () => {
  it("applies defaults for minimal kanon config", () => {
    const parsed = KanonConfigSchema.parse({});
    expect(parsed.version).toBe(1);
    expect(parsed.surface).toBe("workspace");
    expect(parsed.rules.shadowUi).toBe("error");
    expect(parsed.rules.godViewMaxLines).toBe(400);
    expect(KANON_PATHS.cacheDir).toBe(".kanon/.cache");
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

  it("parses an empty asset manifest cleanly", () => {
    const manifest = AssetManifestSchema.parse({});
    expect(manifest.version).toBe(1);
    expect(manifest.assets).toEqual([]);
  });
});
