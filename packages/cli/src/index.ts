import { KANON_PATHS, KanonConfigSchema } from "@kanon/core";
import { createEmptyScanSummary } from "@kanon/scanner";
import { Command } from "commander";
import pc from "picocolors";

export const CLI_VERSION = "0.1.0";

export function createProgram(): Command {
  const program = new Command();

  program
    .name("kanon")
    .description("The canonical UI engineering harness and asset pipeline for AI coding agents.")
    .version(CLI_VERSION);

  program
    .command("scan")
    .description("Scan repository tokens and UI primitives into .kanon/.cache/inventory.json")
    .option("--cwd <dir>", "Target frontend directory", ".")
    .action((options: { cwd: string }) => {
      const config = KanonConfigSchema.parse({ root: options.cwd });
      const summary = createEmptyScanSummary(config);
      console.log(
        `${pc.bold("kanon scan")} ${pc.dim(`(${summary.root})`)} -> ${KANON_PATHS.inventory}`,
      );
      console.log(
        pc.yellow("Scanner engine not yet wired; core contract and CLI bootstrap verified."),
      );
    });

  return program;
}
