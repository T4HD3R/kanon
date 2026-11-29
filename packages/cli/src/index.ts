import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import {
  type Baseline,
  BaselineSchema,
  CHECK_REPORT_SCHEMA_VERSION,
  type CheckReport,
  type Diagnostic,
  KANON_PATHS,
  type KanonConfig,
  KanonConfigSchema,
} from "@kanon/core";
import {
  applyBaseline,
  type BaselineDiff,
  createBaseline,
  discoverProjectConfig,
  renderHtmlReport,
  renderSarifReport,
  scanRepository,
  syncDesignDoc,
} from "@kanon/scanner";
import { Command } from "commander";
import pc from "picocolors";

export const CLI_VERSION = "0.1.0";

function loadConfig(cwd: string): KanonConfig {
  const absCwd = path.resolve(cwd);
  const configPath = path.resolve(absCwd, KANON_PATHS.config);
  if (existsSync(configPath)) {
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
    return KanonConfigSchema.parse(raw);
  }

  return discoverProjectConfig(absCwd).config;
}

function loadBaseline(cwd: string): Baseline | undefined {
  const baselinePath = path.resolve(cwd, KANON_PATHS.baseline);
  if (!existsSync(baselinePath)) {
    return undefined;
  }
  const raw = JSON.parse(readFileSync(baselinePath, "utf8")) as unknown;
  return BaselineSchema.parse(raw);
}

function formatDiagnostics(diagnostics: readonly Diagnostic[]): void {
  const grouped = new Map<string, Diagnostic[]>();
  for (const d of diagnostics) {
    const list = grouped.get(d.ruleId) ?? [];
    list.push(d);
    grouped.set(d.ruleId, list);
  }

  for (const [ruleId, items] of grouped) {
    const sev = items[0]?.severity ?? "warn";
    const badge =
      sev === "error" ? pc.red("ERROR") : sev === "warn" ? pc.yellow("WARN") : pc.blue("ADVISORY");
    console.log(`\n${badge} ${pc.bold(ruleId)} ${pc.dim(`(${items.length})`)}`);
    for (const item of items) {
      console.log(`  ${pc.cyan(`${item.file}:${item.line}`)} — ${item.message}`);
      if (item.locations && item.locations.length > 1) {
        const preview = item.locations
          .slice(0, 5)
          .map((loc) => `${loc.file}:${loc.line}`)
          .join(", ");
        const more =
          item.locations.length > 5
            ? ` (+${item.locations.length - 5} more in --json/--sarif)`
            : "";
        console.log(`    ${pc.dim(`Locations (${item.locations.length}): ${preview}${more}`)}`);
      }
      if (item.fix) {
        const cmdPart = item.fix.command ? `${pc.green(item.fix.command)} — ` : "";
        console.log(`    ${pc.dim("→ Fix:")} ${cmdPart}${pc.dim(item.fix.summary)}`);
      } else if (item.suggestion) {
        console.log(`    ${pc.dim(`→ ${item.suggestion}`)}`);
      }
    }
  }
}

export function createProgram(): Command {
  const program = new Command();

  program
    .name("kanon")
    .description("Keep AI coding agents faithful to your existing design system.")
    .version(CLI_VERSION);

  program
    .command("init")
    .description("Initialize .kanon/config.json and .kanon/.cache/.gitignore in a repository")
    .option("--cwd <dir>", "Target frontend directory", ".")
    .action((options: { cwd: string }) => {
      const absCwd = path.resolve(options.cwd);
      const kanonDir = path.resolve(absCwd, KANON_PATHS.dir);
      const cacheDir = path.resolve(absCwd, KANON_PATHS.cacheDir);
      const configPath = path.resolve(absCwd, KANON_PATHS.config);

      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(path.join(cacheDir, ".gitignore"), "*\n!.gitignore\n", "utf8");

      const config = loadConfig(absCwd);
      if (!existsSync(configPath)) {
        writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
        console.log(`${pc.green("✓")} Created ${KANON_PATHS.config}`);
      } else {
        console.log(`${pc.yellow("!")} ${KANON_PATHS.config} already exists (left unchanged).`);
      }
      console.log(`${pc.green("✓")} Ensured ${kanonDir} and gitignored .cache/`);
    });

  program
    .command("scan")
    .description("Scan repository tokens and UI primitives (read-only unless --write is passed)")
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--write", "Write derived inventory.json and context.md to .kanon/.cache/", false)
    .option("--json", "Output raw inventory JSON", false)
    .action(async (options: { cwd: string; write: boolean; json: boolean }) => {
      const absCwd = path.resolve(options.cwd);
      const config = loadConfig(absCwd);
      const { inventory, diagnostics, contextMarkdown } = await scanRepository(absCwd, config);

      if (options.write) {
        const cacheDir = path.resolve(absCwd, KANON_PATHS.cacheDir);
        mkdirSync(cacheDir, { recursive: true });
        writeFileSync(path.join(cacheDir, ".gitignore"), "*\n!.gitignore\n", "utf8");
        writeFileSync(
          path.resolve(absCwd, KANON_PATHS.inventory),
          `${JSON.stringify(inventory, null, 2)}\n`,
          "utf8",
        );
        writeFileSync(path.resolve(absCwd, KANON_PATHS.context), contextMarkdown, "utf8");
      }

      if (options.json) {
        console.log(JSON.stringify(inventory, null, 2));
        return;
      }

      const usedCount = inventory.primitives.filter((p) => p.usageCount > 0).length;
      const unusedCount = inventory.primitives.length - usedCount;
      const errCount = diagnostics.filter((d) => d.severity === "error").length;
      const warnCount = diagnostics.filter((d) => d.severity === "warn").length;
      const advCount = diagnostics.filter((d) => d.severity === "advisory").length;

      console.log(
        `${pc.bold("kanon scan")} ${pc.dim(`(${inventory.durationMs}ms)`)} — ${inventory.files.length} files, ${inventory.primitives.length} primitives (${pc.green(`${usedCount} used`)} / ${pc.yellow(`${unusedCount} unused`)}), ${inventory.cssTokens.length} CSS tokens`,
      );
      console.log(
        `  Findings: ${pc.red(`${errCount} error(s)`)}, ${pc.yellow(`${warnCount} warning(s)`)}, ${pc.blue(`${advCount} advisory`)}`,
      );
      if (options.write) {
        console.log(
          `  Wrote ${pc.cyan(KANON_PATHS.inventory)} and ${pc.cyan(KANON_PATHS.context)}`,
        );
      } else {
        console.log(
          pc.dim(
            "  Read-only mode. Pass --write to emit .kanon/.cache/inventory.json & context.md.",
          ),
        );
      }
    });

  program
    .command("sync")
    .description("Sync DESIGN.md token table from CSS source of truth and refresh .kanon/.cache/")
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option(
      "--init-block",
      "Append a managed <!-- kanon:tokens:start/end --> block when missing",
      false,
    )
    .option("--json", "Output sync result JSON", false)
    .action(async (options: { cwd: string; initBlock: boolean; json: boolean }) => {
      const absCwd = path.resolve(options.cwd);
      const config = loadConfig(absCwd);
      const firstScan = await scanRepository(absCwd, config);

      const docAbsPath = path.resolve(absCwd, config.root, config.designDoc);
      const docSync = syncDesignDoc(docAbsPath, firstScan.inventory.cssTokens, {
        initBlock: options.initBlock,
        boundaryRoot: absCwd,
      });

      const finalScan = docSync.updated ? await scanRepository(absCwd, config) : firstScan;
      const cacheDir = path.resolve(absCwd, KANON_PATHS.cacheDir);
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(path.join(cacheDir, ".gitignore"), "*\n!.gitignore\n", "utf8");
      writeFileSync(
        path.resolve(absCwd, KANON_PATHS.inventory),
        `${JSON.stringify(finalScan.inventory, null, 2)}\n`,
        "utf8",
      );
      writeFileSync(path.resolve(absCwd, KANON_PATHS.context), finalScan.contextMarkdown, "utf8");

      if (options.json) {
        console.log(
          JSON.stringify(
            {
              designDoc: config.designDoc,
              docSync,
              cacheUpdated: [KANON_PATHS.inventory, KANON_PATHS.context],
            },
            null,
            2,
          ),
        );
        return;
      }

      console.log(
        `${pc.bold("kanon sync")} ${pc.dim(`(${finalScan.inventory.durationMs}ms)`)} — refreshed ${pc.cyan(KANON_PATHS.inventory)} & ${pc.cyan(KANON_PATHS.context)}`,
      );
      if (docSync.mode === "skipped") {
        console.log(
          pc.dim(
            `  ${config.designDoc} not found (pass --init-block to create a managed token doc).`,
          ),
        );
      } else if (docSync.updated) {
        console.log(
          `  ${pc.green("✓")} Synced ${config.designDoc} (${docSync.mode}, ${docSync.updatedCount} token row(s)).`,
        );
      } else {
        console.log(`  ${pc.dim(`${config.designDoc} already up to date (${docSync.mode}).`)}`);
      }
      if (docSync.remainingMissing.length > 0) {
        console.log(
          `  ${pc.yellow("!")} Unmanaged doc still lists missing token(s): ${docSync.remainingMissing.join(", ")} (remove manually or use <!-- kanon:tokens:start/end -->).`,
        );
      }
    });

  program
    .command("check")
    .description("Run deterministic design-system gates (read-only unless updating baseline/HTML)")
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--update-baseline", "Freeze current findings into .kanon/baseline.json", false)
    .option("--no-baseline", "Ignore .kanon/baseline.json and report all findings")
    .option("--html <path>", "Write a self-contained HTML report to the given path")
    .option("--json", "Output versioned machine-readable JSON (schemaVersion: 1)", false)
    .option("--sarif", "Output standard SARIF 2.1.0 JSON", false)
    .action(
      async (options: {
        cwd: string;
        updateBaseline: boolean;
        baseline: boolean;
        html?: string;
        json: boolean;
        sarif: boolean;
      }) => {
        const absCwd = path.resolve(options.cwd);
        const config = loadConfig(absCwd);
        const { inventory, diagnostics } = await scanRepository(absCwd, config);

        if (options.updateBaseline) {
          const baselinePath = path.resolve(absCwd, KANON_PATHS.baseline);
          mkdirSync(path.dirname(baselinePath), { recursive: true });
          const nextBaseline = createBaseline(diagnostics);
          writeFileSync(baselinePath, `${JSON.stringify(nextBaseline, null, 2)}\n`, "utf8");
          console.log(
            `${pc.green("✓")} Frozen ${nextBaseline.entries.length} finding(s) into ${KANON_PATHS.baseline}`,
          );
          return;
        }

        let baselineDiff: BaselineDiff | undefined;
        let activeDiagnostics = diagnostics;
        if (options.baseline) {
          const baseline = loadBaseline(absCwd);
          if (baseline) {
            baselineDiff = applyBaseline(diagnostics, baseline);
            activeDiagnostics = baselineDiff.active;
          }
        }

        if (options.html) {
          const htmlOut = path.resolve(options.html);
          mkdirSync(path.dirname(htmlOut), { recursive: true });
          const html = renderHtmlReport({
            inventory,
            diagnostics,
            ...(baselineDiff ? { baselineDiff } : {}),
          });
          writeFileSync(htmlOut, html, "utf8");
        }

        const errCount = activeDiagnostics.filter((d) => d.severity === "error").length;
        const warnCount = activeDiagnostics.filter((d) => d.severity === "warn").length;
        const advCount = activeDiagnostics.filter((d) => d.severity === "advisory").length;
        const usedPrims = inventory.primitives.filter((p) => p.usageCount > 0).length;

        const report: CheckReport = {
          schemaVersion: CHECK_REPORT_SCHEMA_VERSION,
          tool: {
            name: "kanon",
            version: CLI_VERSION,
          },
          root: inventory.root,
          durationMs: inventory.durationMs,
          summary: {
            files: inventory.files.length,
            primitivesUsed: usedPrims,
            primitivesTotal: inventory.primitives.length,
            cssTokens: inventory.cssTokens.length,
            errors: errCount,
            warnings: warnCount,
            advisories: advCount,
            ...(baselineDiff
              ? {
                  baselined: baselineDiff.baselined.length,
                  resolved: baselineDiff.resolved.length,
                }
              : {}),
          },
          diagnostics: activeDiagnostics,
        };

        if (options.sarif) {
          console.log(JSON.stringify(renderSarifReport(report), null, 2));
        } else if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(
            `${pc.bold("kanon check")} ${pc.dim(`(${inventory.durationMs}ms)`)} — ${inventory.files.length} files · ${usedPrims}/${inventory.primitives.length} primitives used · ${inventory.cssTokens.length} CSS tokens`,
          );
          if (baselineDiff) {
            console.log(
              pc.dim(
                `  Baseline active: ${baselineDiff.baselined.length} frozen, ${baselineDiff.resolved.length} resolved`,
              ),
            );
          }

          if (activeDiagnostics.length === 0) {
            console.log(pc.green("✓ No active Kanon findings."));
          } else {
            formatDiagnostics(activeDiagnostics);
            console.log(
              `\nSummary: ${pc.red(`${errCount} error(s)`)}, ${pc.yellow(`${warnCount} warning(s)`)}, ${pc.blue(`${advCount} advisory`)}`,
            );
          }

          if (options.html) {
            console.log(pc.dim(`  HTML report written to ${path.resolve(options.html)}`));
          }
        }

        if (errCount > 0) {
          process.exitCode = 1;
        }
      },
    );

  return program;
}
