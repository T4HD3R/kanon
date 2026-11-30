#!/usr/bin/env node
/**
 * Emits `docs/report-schema.json` (JSON Schema Draft 2020-12) directly from
 * `@kanon-ui/core`'s Zod v4 `CheckReportSchema` and `ErrorReportSchema`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateReportJsonSchema } from "../packages/core/dist/index.js";

const repoRoot = path.resolve(import.meta.dirname, "..");
const outPath = path.join(repoRoot, "docs", "report-schema.json");
const schema = generateReportJsonSchema();

mkdirSync(path.dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(schema, null, 2)}\n`, "utf8");
console.log(`✓ Wrote ${path.relative(repoRoot, outPath)}`);
