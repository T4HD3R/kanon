import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    cli: "src/cli.ts",
  },
  format: ["esm"],
  fixedExtension: false,
  platform: "node",
  target: "node22",
  dts: true,
  clean: true,
  deps: {
    alwaysBundle: ["@kanon/core", "@kanon/scanner"],
    onlyBundle: false,
  },
  copy: [{ from: "../../skills/kanon/SKILL.md", to: "dist/skills/kanon" }],
});
