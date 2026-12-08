#!/usr/bin/env node
/**
 * Emits `docs/report-schema.json`, `docs/config-schema.json`, and `docs/canon-schema.json`
 * (JSON Schema Draft 2020-12) directly from `@kanon-ui/core` Zod v4 schemas.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  generateCanonJsonSchema,
  generateConfigJsonSchema,
  generateReportJsonSchema,
} from "../packages/core/dist/index.js";

const repoRoot = path.resolve(import.meta.dirname, "..");
const docsDir = path.join(repoRoot, "docs");
mkdirSync(docsDir, { recursive: true });

const targets = [
  ["report-schema.json", generateReportJsonSchema()],
  ["config-schema.json", generateConfigJsonSchema()],
  ["canon-schema.json", generateCanonJsonSchema()],
];

for (const [fileName, schema] of targets) {
  const outPath = path.join(docsDir, fileName);
  writeFileSync(outPath, `${JSON.stringify(schema, null, 2)}\n`, "utf8");
  console.log(`✓ Wrote ${path.relative(repoRoot, outPath)}`);
}
