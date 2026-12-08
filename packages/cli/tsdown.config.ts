import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    cli: "src/cli.ts",
  },
  format: ["esm"],
  fixedExtension: false,
  platform: "node",
  target: "node20",
  dts: true,
  clean: true,
  deps: {
    alwaysBundle: [
      "@kanon-ui/core",
      "@kanon-ui/compiler",
      "@kanon-ui/scanner",
      "@kanon-ui/verifier",
      "@kanon-ui/mcp",
    ],
    onlyBundle: false,
  },
  copy: [{ from: "../../skills/kanon/SKILL.md", to: "dist/skills/kanon" }],
});
