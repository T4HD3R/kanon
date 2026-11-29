import { KanonConfigSchema } from "@kanon/core";
import { describe, expect, it } from "vitest";
import { createEmptyScanSummary } from "./index.js";

describe("@kanon/scanner bootstrap", () => {
  it("creates a baseline scan summary from parsed config", () => {
    const config = KanonConfigSchema.parse({ root: "apps/web" });
    const summary = createEmptyScanSummary(config);
    expect(summary.root).toBe("apps/web");
    expect(summary.diagnostics).toEqual([]);
  });
});
