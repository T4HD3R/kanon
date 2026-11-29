import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { type Diagnostic, KANON_PATHS, type KanonConfig, KanonConfigSchema } from "@kanon/core";
import { scanRepository } from "@kanon/scanner";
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

  // Zero-config auto-detection for existing React/Astro + Tailwind v4 + shadcn repos
  const cssCandidates = [
    "src/styles/global.css",
    "src/app/globals.css",
    "src/index.css",
    "src/globals.css",
  ];
  const detectedCss = cssCandidates.find((c) => existsSync(path.resolve(absCwd, c)));

  return KanonConfigSchema.parse(detectedCss ? { cssEntry: detectedCss } : {});
}

function formatDiagnostics(diagnostics: readonly Diagnostic[]): void {
  const grouped = new Map<string, Diagnostic[]>();
  for (const d of diagnostics) {
    const list = grouped.get(d.ruleId) ?? [];
    list.push(d);
    grouped.set(d.ruleId, list);
  }

  for (const [ruleId, items] of grouped) {
    const hasError = items.some((i) => i.severity === "error");
    const badge = hasError ? pc.red("ERROR") : pc.yellow("WARN");
    console.log(`\n${badge} ${pc.bold(ruleId)} ${pc.dim(`(${items.length})`)}`);
    for (const item of items) {
      console.log(`  ${pc.cyan(item.file)} — ${item.message}`);
      if (item.suggestion) {
        console.log(`    ${pc.dim(`→ ${item.suggestion}`)}`);
      }
    }
  }
}

export function createProgram(): Command {
  const program = new Command();

  program
    .name("kanon")
    .description("The canonical UI engineering harness and asset pipeline for AI coding agents.")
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

      console.log(
        `${pc.bold("kanon scan")} ${pc.dim(`(${inventory.durationMs}ms)`)} — ${inventory.files.length} files, ${inventory.primitives.length} primitives (${pc.green(`${usedCount} used`)} / ${pc.yellow(`${unusedCount} unused`)}), ${inventory.cssTokens.length} CSS tokens`,
      );
      console.log(
        `  Findings: ${pc.red(`${errCount} error(s)`)}, ${pc.yellow(`${warnCount} warning(s)`)}`,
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
    .command("check")
    .description("Run deterministic Kanon UI engineering gates (read-only)")
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--json", "Output structured diagnostics JSON", false)
    .action(async (options: { cwd: string; json: boolean }) => {
      const absCwd = path.resolve(options.cwd);
      const config = loadConfig(absCwd);
      const { inventory, diagnostics } = await scanRepository(absCwd, config);

      const errCount = diagnostics.filter((d) => d.severity === "error").length;
      const warnCount = diagnostics.filter((d) => d.severity === "warn").length;

      if (options.json) {
        console.log(
          JSON.stringify(
            {
              root: inventory.root,
              durationMs: inventory.durationMs,
              errors: errCount,
              warnings: warnCount,
              diagnostics,
            },
            null,
            2,
          ),
        );
      } else {
        console.log(
          `${pc.bold("kanon check")} ${pc.dim(`(${inventory.durationMs}ms)`)} — ${inventory.files.length} files scanned`,
        );
        if (diagnostics.length === 0) {
          console.log(pc.green("✓ All Kanon engineering gates passed."));
        } else {
          formatDiagnostics(diagnostics);
          console.log(
            `\nSummary: ${pc.red(`${errCount} error(s)`)}, ${pc.yellow(`${warnCount} warning(s)`)}`,
          );
        }
      }

      if (errCount > 0) {
        process.exitCode = 1;
      }
    });

  return program;
}
