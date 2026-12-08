import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import {
  type Baseline,
  BaselineSchema,
  CHECK_REPORT_SCHEMA_VERSION,
  type CheckReport,
  type Diagnostic,
  type ErrorReport,
  KANON_PATHS,
  type KanonConfig,
  KanonConfigSchema,
  KanonError,
  type KanonErrorCode,
} from "@kanon-ui/core";
import {
  applyBaseline,
  assertWithinBoundary,
  type BaselineDiff,
  type ChangedFilesResult,
  createBaseline,
  detectProjectTooling,
  discoverProjectConfig,
  filterDiagnosticsByChangedFiles,
  findWorkspaceRoot,
  getChangedFiles,
  type InspectResult,
  inspectTarget,
  renderHtmlReport,
  renderSarifReport,
  scanRepository,
  syncAgentsDoc,
  syncDesignDoc,
} from "@kanon-ui/scanner";
import { Command, CommanderError } from "commander";
import pc from "picocolors";
import { registerV2Commands } from "./v2-commands.js";

let cachedCliVersion: string | undefined;

/**
 * Lazily reads the CLI version from package.json so importing the library does not perform
 * eager filesystem I/O at module evaluation time.
 */
export function getCliVersion(): string {
  if (cachedCliVersion !== undefined) {
    return cachedCliVersion;
  }
  const pkgUrl = new URL("../package.json", import.meta.url);
  const parsed = JSON.parse(readFileSync(pkgUrl, "utf8")) as { version?: unknown };
  if (typeof parsed.version !== "string" || parsed.version.length === 0) {
    throw new Error(`Invalid or missing version field in ${pkgUrl.pathname}`);
  }
  cachedCliVersion = parsed.version;
  return cachedCliVersion;
}

/**
 * Rewrites `kanon inspect --<css-token> [options]` so CSS custom properties starting with `--`
 * work directly as the `<target>` argument without requiring an explicit `--` separator,
 * while still letting Commander reject genuinely unknown flags and leaving other commands untouched.
 */
function normalizeInspectArgv(
  argv: readonly string[],
  from?: "node" | "electron" | "user",
): string[] {
  const cmdIdx = from === "user" ? 0 : 2;
  if (argv[cmdIdx] !== "inspect") {
    return [...argv];
  }

  const head = argv.slice(0, cmdIdx + 1);
  const rest = argv.slice(cmdIdx + 1);
  const optionTokens: string[] = [];
  let hasPositional = false;
  let cssTokenTarget: string | undefined;

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] ?? "";
    if (arg === "--") {
      return [...argv];
    }
    if (arg === "--cwd") {
      optionTokens.push(arg);
      if (i + 1 < rest.length) {
        optionTokens.push(rest[i + 1] ?? "");
        i += 1;
      }
      continue;
    }
    if (arg.startsWith("--cwd=") || arg === "--json" || arg === "-h" || arg === "--help") {
      optionTokens.push(arg);
      continue;
    }
    if (!arg.startsWith("-")) {
      hasPositional = true;
      optionTokens.push(arg);
      continue;
    }
    if (!hasPositional && cssTokenTarget === undefined && /^--[a-zA-Z0-9_-]+$/.test(arg)) {
      cssTokenTarget = arg;
      continue;
    }
    optionTokens.push(arg);
  }

  // If a positional target was also provided (e.g. `kanon inspect --jsn button`),
  // leave argv untouched so Commander reports the typo as an unknown option.
  if (cssTokenTarget === undefined || hasPositional) {
    return [...argv];
  }
  return [...head, ...optionTokens, "--", cssTokenTarget];
}

function assertValidCwd(cwd: string): string {
  const absCwd = path.resolve(cwd);
  if (!existsSync(absCwd)) {
    throw new KanonError("KANON_INVALID_CWD", `Target directory does not exist: "${absCwd}".`, {
      hint: "Verify the --cwd path exists and points to a frontend workspace directory.",
    });
  }
  let isDir = false;
  try {
    isDir = statSync(absCwd).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    throw new KanonError(
      "KANON_INVALID_CWD",
      `Target --cwd path is not a directory: "${absCwd}".`,
      {
        hint: "Pass a directory path to --cwd.",
      },
    );
  }
  return absCwd;
}

function loadConfig(cwd: string): KanonConfig {
  const absCwd = assertValidCwd(cwd);
  const workspaceRoot = findWorkspaceRoot(absCwd);
  const configPath = path.resolve(absCwd, KANON_PATHS.config);
  if (existsSync(configPath)) {
    try {
      assertWithinBoundary(workspaceRoot, configPath, KANON_PATHS.config);
      const raw = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
      return KanonConfigSchema.parse(raw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new KanonError("KANON_INVALID_CONFIG", `Invalid ${KANON_PATHS.config}: ${msg}`, {
        hint: "Fix syntax or schema errors in .kanon/config.json.",
        cause: err,
      });
    }
  }

  try {
    return discoverProjectConfig(absCwd).config;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new KanonError("KANON_INVALID_CONFIG", msg, {
      hint: "Fix invalid JSON in components.json or tsconfig.json.",
      cause: err,
    });
  }
}

function loadBaseline(cwd: string): Baseline | undefined {
  const workspaceRoot = findWorkspaceRoot(cwd);
  const baselinePath = path.resolve(cwd, KANON_PATHS.baseline);
  if (!existsSync(baselinePath)) {
    return undefined;
  }
  try {
    assertWithinBoundary(workspaceRoot, baselinePath, KANON_PATHS.baseline);
    const raw = JSON.parse(readFileSync(baselinePath, "utf8")) as unknown;
    return BaselineSchema.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new KanonError("KANON_INVALID_BASELINE", `Invalid ${KANON_PATHS.baseline}: ${msg}`, {
      hint: "Regenerate the baseline with `kanon check --update-baseline`.",
      cause: err,
    });
  }
}

function writeCacheFiles(
  absCwd: string,
  workspaceRoot: string,
  inventory: unknown,
  contextMarkdown: string,
): void {
  const kanonDir = path.resolve(absCwd, KANON_PATHS.dir);
  const cacheDir = path.resolve(absCwd, KANON_PATHS.cacheDir);
  const gitignorePath = path.join(cacheDir, ".gitignore");
  const inventoryPath = path.resolve(absCwd, KANON_PATHS.inventory);
  const contextPath = path.resolve(absCwd, KANON_PATHS.context);

  assertWithinBoundary(workspaceRoot, kanonDir, KANON_PATHS.dir);
  assertWithinBoundary(workspaceRoot, cacheDir, KANON_PATHS.cacheDir);
  assertWithinBoundary(workspaceRoot, gitignorePath, `${KANON_PATHS.cacheDir}/.gitignore`);
  assertWithinBoundary(workspaceRoot, inventoryPath, KANON_PATHS.inventory);
  assertWithinBoundary(workspaceRoot, contextPath, KANON_PATHS.context);

  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(gitignorePath, "*\n!.gitignore\n", "utf8");
  writeFileSync(inventoryPath, `${JSON.stringify(inventory, null, 2)}\n`, "utf8");
  writeFileSync(contextPath, contextMarkdown, "utf8");
}

function formatLoc(loc: { file: string; line: number; column?: number | undefined }): string {
  return loc.column !== undefined
    ? `${loc.file}:${loc.line}:${loc.column}`
    : `${loc.file}:${loc.line}`;
}

function formatDiagnostics(diagnostics: readonly Diagnostic[]): void {
  const grouped = new Map<string, Diagnostic[]>();
  for (const d of diagnostics) {
    const list = grouped.get(d.ruleId) ?? [];
    list.push(d);
    grouped.set(d.ruleId, list);
  }

  const severityRank: Record<Diagnostic["severity"], number> = {
    error: 0,
    warn: 1,
    advisory: 2,
  };
  const sortedGroups = [...grouped.entries()].toSorted(
    ([, a], [, b]) =>
      (severityRank[a[0]?.severity ?? "warn"] ?? 1) - (severityRank[b[0]?.severity ?? "warn"] ?? 1),
  );

  for (const [ruleId, items] of sortedGroups) {
    const sev = items[0]?.severity ?? "warn";
    const badge =
      sev === "error" ? pc.red("ERROR") : sev === "warn" ? pc.yellow("WARN") : pc.blue("ADVISORY");
    console.log(`\n${badge} ${pc.bold(ruleId)} ${pc.dim(`(${items.length})`)}`);

    // Always list every error; keep warn/advisory compact for a scannable one-screen summary
    const maxItems = sev === "error" ? items.length : 8;
    const shown = items.slice(0, maxItems);

    for (const item of shown) {
      console.log(`  ${pc.cyan(formatLoc(item))} — ${item.message}`);
      if (item.newLocations && item.newLocations.length > 0) {
        const preview = item.newLocations.slice(0, 4).map(formatLoc).join(", ");
        const more =
          item.newLocations.length > 4 ? ` (+${item.newLocations.length - 4} more in --json)` : "";
        console.log(
          `    ${pc.yellow(`New locations (${item.newLocations.length}): ${preview}${more}`)}`,
        );
      } else if (item.locations && item.locations.length > 1) {
        const preview = item.locations.slice(0, 4).map(formatLoc).join(", ");
        const more =
          item.locations.length > 4
            ? ` (+${item.locations.length - 4} more in --json/--sarif)`
            : "";
        console.log(`    ${pc.dim(`Locations (${item.locations.length}): ${preview}${more}`)}`);
      }
      if (item.fix) {
        const fixCmd =
          "command" in item.fix && typeof item.fix.command === "string"
            ? item.fix.command
            : undefined;
        const cmdPart = fixCmd ? `${pc.green(fixCmd)} — ` : "";
        console.log(`    ${pc.dim("→ Fix:")} ${cmdPart}${pc.dim(item.fix.summary)}`);
      } else if (item.suggestion) {
        console.log(`    ${pc.dim(`→ ${item.suggestion}`)}`);
      }
    }

    if (items.length > maxItems) {
      console.log(
        `  ${pc.dim(`... +${items.length - maxItems} more ${ruleId} finding(s) (run with --json for full list)`)}`,
      );
    }
  }
}

function formatInspectResult(result: InspectResult): void {
  if (result.kind === "not-found") {
    console.error(`${pc.red("✗")} No primitive or CSS token matching "${result.query}".`);
    if (result.suggestions.length > 0) {
      console.error(`  ${pc.dim("Closest matches:")} ${result.suggestions.join(", ")}`);
    }
    return;
  }

  if (result.kind === "primitive") {
    const p = result.primitive;
    console.log(`${pc.bold(p.name)} ${pc.dim("(UI primitive)")}`);
    console.log(`  ${pc.dim("File:")}     ${pc.cyan(`${p.file}:${p.line}`)}`);
    console.log(`  ${pc.dim("Import:")}   ${pc.green(result.importPath)}`);
    console.log(`  ${pc.dim("Exports:")}  ${p.exports.length > 0 ? p.exports.join(", ") : "-"}`);
    console.log(`  ${pc.dim("Variants:")} ${p.variants.length > 0 ? p.variants.join(", ") : "-"}`);
    console.log(`  ${pc.dim("Usages:")}   ${p.usageCount} file(s)`);
    if (result.usedInFiles.length > 0) {
      const preview = result.usedInFiles.slice(0, 15);
      for (const file of preview) {
        console.log(`    - ${file}`);
      }
      if (result.usedInFiles.length > preview.length) {
        console.log(`    ${pc.dim(`... +${result.usedInFiles.length - preview.length} more`)}`);
      }
    }
    if (result.relatedDiagnostics.length > 0) {
      console.log(`  ${pc.dim("Findings:")}`);
      for (const d of result.relatedDiagnostics) {
        console.log(`    - [${d.severity.toUpperCase()}] ${d.ruleId}: ${d.message}`);
      }
    }
    return;
  }

  const t = result.token;
  console.log(`${pc.bold(t.name)} ${pc.dim(`(CSS token · ${result.group})`)}`);
  console.log(`  ${pc.dim("Defined:")}  ${pc.cyan(`${t.file ?? "CSS"}:${t.line}`)}`);
  console.log(`  ${pc.dim("Light:")}    ${t.lightValue ?? "-"}`);
  console.log(`  ${pc.dim("Dark:")}     ${t.darkValue ?? "-"}`);
  console.log(`  ${pc.dim("@theme:")}   ${t.themeMapped ? pc.green("mapped") : "no"}`);
  if (result.docToken) {
    console.log(
      `  ${pc.dim("Doc:")}      ${result.docToken.file}:${result.docToken.line} (${result.docToken.lightValue ?? "listed"})`,
    );
  }
  console.log(
    `  ${pc.dim("Refs:")}     ${result.totalReferences} across ${result.references.length} file(s)`,
  );
  for (const ref of result.references.slice(0, 15)) {
    const linesStr = ref.lines.slice(0, 6).join(", ");
    const suffix = ref.lines.length > 6 ? `, +${ref.lines.length - 6}` : "";
    console.log(`    - ${pc.cyan(ref.file)} (L${linesStr}${suffix})`);
  }
  if (result.references.length > 15) {
    console.log(`    ${pc.dim(`... +${result.references.length - 15} more file(s)`)}`);
  }
  if (result.utilityUsages && result.totalUtilityUsages > 0) {
    console.log(
      `  ${pc.dim("Utilities:")} ${result.totalUtilityUsages} class usage(s) across ${result.utilityUsages.files.length} file(s)`,
    );
    for (const usage of result.utilityUsages.files.slice(0, 15)) {
      const classes = usage.utilities.slice(0, 4).join(", ");
      const linesStr = usage.lines.slice(0, 6).join(", ");
      const suffix = usage.lines.length > 6 ? `, +${usage.lines.length - 6}` : "";
      console.log(`    - ${pc.cyan(usage.file)} [${classes}] (L${linesStr}${suffix})`);
    }
    if (result.utilityUsages.files.length > 15) {
      console.log(`    ${pc.dim(`... +${result.utilityUsages.files.length - 15} more file(s)`)}`);
    }
  }
  if (result.relatedDiagnostics.length > 0) {
    console.log(`  ${pc.dim("Findings:")}`);
    for (const d of result.relatedDiagnostics) {
      console.log(`    - [${d.severity.toUpperCase()}] ${d.ruleId}: ${d.message}`);
    }
  }
}

type CheckOutputFormat = "text" | "json" | "sarif";

function resolveCheckFormat(options: {
  json: boolean;
  sarif: boolean;
  format?: string | undefined;
}): CheckOutputFormat {
  if (options.json && options.sarif) {
    throw new KanonError(
      "KANON_CONFLICTING_FLAGS",
      "Cannot combine --json and --sarif; choose a single output format.",
      { hint: "Use either --json, --sarif, or --format <text|json|sarif>." },
    );
  }
  if (options.format !== undefined) {
    const lower = options.format.toLowerCase();
    if (lower !== "text" && lower !== "json" && lower !== "sarif") {
      throw new KanonError(
        "KANON_CONFLICTING_FLAGS",
        `Invalid --format value "${options.format}". Expected one of: text, json, sarif.`,
      );
    }
    if ((options.json && lower !== "json") || (options.sarif && lower !== "sarif")) {
      throw new KanonError(
        "KANON_CONFLICTING_FLAGS",
        `Cannot combine --format ${lower} with ${options.json ? "--json" : "--sarif"}.`,
      );
    }
    return lower;
  }
  if (options.sarif) {
    return "sarif";
  }
  if (options.json) {
    return "json";
  }
  return "text";
}

function argvRequestsStructuredOutput(argv: readonly string[]): boolean {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--json" || arg === "--sarif") {
      return true;
    }
    if (arg === "--format") {
      const next = argv[i + 1]?.toLowerCase();
      if (next === "json" || next === "sarif") {
        return true;
      }
    }
    if (arg === "--format=json" || arg === "--format=sarif") {
      return true;
    }
  }
  return false;
}

export function createProgram(): Command {
  const version = getCliVersion();
  const program = new Command();

  program
    .name("kanon")
    .description("Keep AI coding agents faithful to your existing design system.")
    .version(version);

  program
    .command("init")
    .description(
      "Detect project layout, run initial health check, and initialize .kanon/ contracts",
    )
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option(
      "-y, --yes",
      "Non-interactive defaults (write config, refresh cache, freeze baseline if findings exist)",
      false,
    )
    .option("--baseline", "Write initial .kanon/baseline.json from current findings", false)
    .option("--agents", "Inject/update the managed Kanon guardrail block in AGENTS.md", false)
    .option("--json", "Output initialization result JSON", false)
    .action(
      async (options: {
        cwd: string;
        yes: boolean;
        baseline: boolean;
        agents: boolean;
        json: boolean;
      }) => {
        const absCwd = assertValidCwd(options.cwd);
        const workspaceRoot = findWorkspaceRoot(absCwd);
        const configPath = path.resolve(absCwd, KANON_PATHS.config);
        const baselinePath = path.resolve(absCwd, KANON_PATHS.baseline);

        const discovered = discoverProjectConfig(absCwd);
        const configExisted = existsSync(configPath);
        const config = configExisted ? loadConfig(absCwd) : discovered.config;
        const cssAbsPath = path.resolve(absCwd, config.root, config.cssEntry);
        const hasDeclaredOrExistingCss =
          configExisted || discovered.cssDeclared || existsSync(cssAbsPath);
        if (!configExisted && !hasDeclaredOrExistingCss) {
          config.rules.missingCssEntry = "off";
        }
        const tooling = detectProjectTooling(absCwd, cssAbsPath);

        const kanonDir = path.resolve(absCwd, KANON_PATHS.dir);
        assertWithinBoundary(workspaceRoot, kanonDir, KANON_PATHS.dir);
        mkdirSync(kanonDir, { recursive: true });
        if (!configExisted) {
          assertWithinBoundary(workspaceRoot, configPath, KANON_PATHS.config);
          writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
        }

        const { inventory, diagnostics, contextMarkdown } = await scanRepository(absCwd, config, {
          expectCssEntry: hasDeclaredOrExistingCss,
        });
        writeCacheFiles(absCwd, workspaceRoot, inventory, contextMarkdown);

        const shouldWriteBaseline =
          options.baseline || (options.yes && !existsSync(baselinePath) && diagnostics.length > 0);
        let baselineWrittenCount: number | undefined;
        if (shouldWriteBaseline) {
          const nextBaseline = createBaseline(diagnostics, { rootDir: inventory.root });
          assertWithinBoundary(workspaceRoot, path.dirname(baselinePath), KANON_PATHS.dir);
          assertWithinBoundary(workspaceRoot, baselinePath, KANON_PATHS.baseline);
          mkdirSync(path.dirname(baselinePath), { recursive: true });
          writeFileSync(baselinePath, `${JSON.stringify(nextBaseline, null, 2)}\n`, "utf8");
          baselineWrittenCount = nextBaseline.entries.length;
        }

        const agentsResult = options.agents
          ? syncAgentsDoc(path.resolve(absCwd, "AGENTS.md"), { boundaryRoot: workspaceRoot })
          : undefined;

        const usedPrims = inventory.primitives.filter((p) => p.usageCount > 0).length;
        const errCount = diagnostics.filter((d) => d.severity === "error").length;
        const warnCount = diagnostics.filter((d) => d.severity === "warn").length;
        const advCount = diagnostics.filter((d) => d.severity === "advisory").length;

        if (options.json) {
          console.log(
            JSON.stringify(
              {
                root: absCwd,
                configCreated: !configExisted,
                configPath: KANON_PATHS.config,
                detectedSources: discovered.detectedSources,
                tooling,
                summary: {
                  durationMs: inventory.durationMs,
                  files: inventory.files.length,
                  primitivesUsed: usedPrims,
                  primitivesTotal: inventory.primitives.length,
                  cssTokens: inventory.cssTokens.length,
                  errors: errCount,
                  warnings: warnCount,
                  advisories: advCount,
                },
                ...(baselineWrittenCount !== undefined
                  ? { baselineFrozen: baselineWrittenCount }
                  : {}),
                ...(agentsResult ? { agentsSync: agentsResult } : {}),
              },
              null,
              2,
            ),
          );
          return;
        }

        console.log(`${pc.bold("kanon init")} ${pc.dim(`(${inventory.durationMs}ms)`)}`);
        console.log(
          `  ${configExisted ? pc.yellow("!") : pc.green("✓")} ${KANON_PATHS.config} ${configExisted ? "(existing, kept unchanged)" : "(created)"}`,
        );
        console.log(
          `  ${pc.green("✓")} Refreshed ${pc.cyan(KANON_PATHS.inventory)} & ${pc.cyan(KANON_PATHS.context)}`,
        );

        const sourcesLabel =
          discovered.detectedSources.length > 0
            ? discovered.detectedSources.join(", ")
            : "directory conventions";
        console.log(
          `  ${pc.dim("Detected:")} ${sourcesLabel} · uiDir=${config.uiDir} · css=${config.cssEntry}`,
        );

        const linterNotes: string[] = [];
        if (tooling.hasTailwindV4) linterNotes.push("Tailwind v4");
        if (tooling.hasOxlint) linterNotes.push("oxlint");
        if (tooling.hasShadcnLint) linterNotes.push("@shadcn/lint");
        console.log(
          `  ${pc.dim("Tooling:")}  ${linterNotes.length > 0 ? linterNotes.join(", ") : "none detected"}${!tooling.hasShadcnLint ? pc.dim(" (tip: pair with oxlint + @shadcn/lint for single-file class rules)") : ""}`,
        );

        console.log(
          `  ${pc.dim("Health:")}   ${inventory.files.length} files · ${usedPrims}/${inventory.primitives.length} primitives used · ${inventory.cssTokens.length} tokens · ${pc.red(`${errCount} error(s)`)}, ${pc.yellow(`${warnCount} warn`)}, ${pc.blue(`${advCount} advisory`)}`,
        );

        if (baselineWrittenCount !== undefined) {
          console.log(
            `  ${pc.green("✓")} Froze ${baselineWrittenCount} existing finding(s) into ${pc.cyan(KANON_PATHS.baseline)}`,
          );
        } else if (diagnostics.length > 0 && !existsSync(baselinePath)) {
          console.log(
            `  ${pc.dim("Tip:")} Run ${pc.green("kanon check --update-baseline")} to freeze legacy debt so CI only blocks new drift.`,
          );
        }

        if (agentsResult) {
          console.log(`  ${pc.green("✓")} AGENTS.md guardrail block (${agentsResult.mode})`);
        } else {
          console.log(
            `  ${pc.dim("Tip:")} Run ${pc.green("kanon init --agents")} to add Kanon's 6-line guardrail block to AGENTS.md.`,
          );
        }
      },
    );

  program
    .command("scan")
    .description("Scan repository tokens and UI primitives (read-only unless --write is passed)")
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--write", "Write derived inventory.json and context.md to .kanon/.cache/", false)
    .option("--json", "Output raw inventory JSON", false)
    .action(async (options: { cwd: string; write: boolean; json: boolean }) => {
      const absCwd = assertValidCwd(options.cwd);
      const workspaceRoot = findWorkspaceRoot(absCwd);
      const config = loadConfig(absCwd);
      const { inventory, diagnostics, contextMarkdown } = await scanRepository(absCwd, config);

      if (options.write) {
        writeCacheFiles(absCwd, workspaceRoot, inventory, contextMarkdown);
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
    .command("inspect")
    .argument(
      "<target>",
      "UI primitive name/export (e.g. button, CardHeader) or CSS token (e.g. --primary)",
    )
    .description(
      "Inspect a single UI primitive or CSS token on demand (exports, variants, values, references)",
    )
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--json", "Output structured inspection JSON", false)
    .action(async (target: string, options: { cwd: string; json: boolean }) => {
      const absCwd = assertValidCwd(options.cwd);
      const config = loadConfig(absCwd);
      const { inventory, diagnostics } = await scanRepository(absCwd, config);
      const result = inspectTarget(inventory, diagnostics, target, config);

      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        formatInspectResult(result);
      }

      if (result.kind === "not-found") {
        process.exitCode = 1;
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
      const absCwd = assertValidCwd(options.cwd);
      const workspaceRoot = findWorkspaceRoot(absCwd);
      const config = loadConfig(absCwd);
      const firstScan = await scanRepository(absCwd, config);

      const docAbsPath = path.resolve(absCwd, config.root, config.designDoc);
      const docSync = syncDesignDoc(docAbsPath, firstScan.inventory.cssTokens, {
        initBlock: options.initBlock,
        boundaryRoot: workspaceRoot,
      });

      const finalScan = docSync.updated ? await scanRepository(absCwd, config) : firstScan;
      writeCacheFiles(absCwd, workspaceRoot, finalScan.inventory, finalScan.contextMarkdown);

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
    .option(
      "--changed [base]",
      "Only report findings affecting Git-changed files (optional base ref, e.g. origin/main)",
    )
    .option("--update-baseline", "Freeze current findings into .kanon/baseline.json", false)
    .option("--no-baseline", "Ignore .kanon/baseline.json and report all findings")
    .option(
      "--fail-on-regression",
      "Exit with code 1 when any baselined finding regresses beyond its frozen watermark (even warn-tier)",
      false,
    )
    .option(
      "--allow-empty",
      "Allow exit 0 when 0 source files, no CSS entry, and no UI primitives are detected",
      false,
    )
    .option(
      "--html [path]",
      "Write a self-contained HTML report (defaults to .kanon/.cache/report.html)",
    )
    .option("--format <format>", "Output format: text, json, or sarif")
    .option("--json", "Output versioned machine-readable JSON (schemaVersion: 1)", false)
    .option("--sarif", "Output standard SARIF 2.1.0 JSON", false)
    .action(
      async (options: {
        cwd: string;
        changed?: boolean | string | undefined;
        updateBaseline: boolean;
        baseline: boolean;
        failOnRegression: boolean;
        allowEmpty: boolean;
        html?: boolean | string | undefined;
        format?: string | undefined;
        json: boolean;
        sarif: boolean;
      }) => {
        const format = resolveCheckFormat(options);

        if (options.updateBaseline && options.changed !== undefined) {
          throw new KanonError(
            "KANON_CONFLICTING_FLAGS",
            "--update-baseline cannot be combined with --changed; baselines must be generated from a full repository scan.",
          );
        }

        const absCwd = assertValidCwd(options.cwd);
        const workspaceRoot = findWorkspaceRoot(absCwd);
        const config = loadConfig(absCwd);
        const { inventory, diagnostics } = await scanRepository(absCwd, config);

        if (
          !options.allowEmpty &&
          inventory.files.length === 0 &&
          !inventory.cssEntry &&
          inventory.primitives.length === 0
        ) {
          throw new KanonError(
            "KANON_NO_SURFACE",
            `No scannable UI surface found at "${absCwd}" (0 source files, no CSS entry, and no UI primitives detected).`,
            {
              hint: "Check --cwd, configure .kanon/config.json, or pass --allow-empty if this directory is intentionally empty.",
            },
          );
        }

        if (options.updateBaseline) {
          const baselinePath = path.resolve(absCwd, KANON_PATHS.baseline);
          assertWithinBoundary(workspaceRoot, path.dirname(baselinePath), KANON_PATHS.dir);
          assertWithinBoundary(workspaceRoot, baselinePath, KANON_PATHS.baseline);
          mkdirSync(path.dirname(baselinePath), { recursive: true });
          const nextBaseline = createBaseline(diagnostics, { rootDir: inventory.root });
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
            baselineDiff = applyBaseline(diagnostics, baseline, { rootDir: inventory.root });
            activeDiagnostics = baselineDiff.active;
          }
        }

        let changedInfo: ChangedFilesResult | undefined;
        if (options.changed !== undefined) {
          const baseRef = typeof options.changed === "string" ? options.changed : undefined;
          changedInfo = getChangedFiles(inventory.root, baseRef);
          activeDiagnostics = filterDiagnosticsByChangedFiles(
            activeDiagnostics,
            inventory,
            changedInfo.files,
          );
        }

        let htmlOutPath: string | undefined;
        if (options.html !== undefined && options.html !== false) {
          htmlOutPath =
            typeof options.html === "string"
              ? path.resolve(absCwd, options.html)
              : path.resolve(absCwd, KANON_PATHS.reportHtml);
          assertWithinBoundary(workspaceRoot, htmlOutPath, "HTML report");
          mkdirSync(path.dirname(htmlOutPath), { recursive: true });
          const html = renderHtmlReport({
            inventory,
            diagnostics: changedInfo ? activeDiagnostics : diagnostics,
            ...(baselineDiff && !changedInfo ? { baselineDiff } : {}),
          });
          writeFileSync(htmlOutPath, html, "utf8");
        }

        const errCount = activeDiagnostics.filter((d) => d.severity === "error").length;
        const warnCount = activeDiagnostics.filter((d) => d.severity === "warn").length;
        const advCount = activeDiagnostics.filter((d) => d.severity === "advisory").length;
        const regressionCount = activeDiagnostics.filter((d) => d.regression !== undefined).length;
        const usedPrims = inventory.primitives.filter((p) => p.usageCount > 0).length;

        const failOnRegression = options.failOnRegression || config.failOn.includes("regression");
        const shouldFail = errCount > 0 || (failOnRegression && regressionCount > 0);

        const report: CheckReport = {
          schemaVersion: CHECK_REPORT_SCHEMA_VERSION,
          tool: {
            name: "kanon",
            version,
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
                  regressions: regressionCount,
                }
              : {}),
          },
          diagnostics: activeDiagnostics,
        };

        if (format === "sarif") {
          console.log(
            JSON.stringify(renderSarifReport(report, { repoRoot: workspaceRoot }), null, 2),
          );
        } else if (format === "json") {
          console.log(JSON.stringify(report, null, 2));
        } else {
          const changedTag = changedInfo
            ? ` ${pc.cyan(`[changed: ${changedInfo.files.length} file(s)${changedInfo.baseRef ? ` vs ${changedInfo.baseRef}` : ""}]`)}`
            : "";
          const statusBadge = shouldFail
            ? pc.red("FAIL")
            : warnCount > 0
              ? pc.yellow("PASS (with warnings)")
              : pc.green("PASS");

          console.log(
            `${pc.bold("kanon check")} ${statusBadge} ${pc.dim(`(${inventory.durationMs}ms)`)}${changedTag}`,
          );
          console.log(
            `  ${pc.dim("Scope:")}   ${inventory.files.length} files · ${usedPrims}/${inventory.primitives.length} primitives used · ${inventory.cssTokens.length} CSS tokens`,
          );
          console.log(
            `  ${pc.dim("Results:")} ${pc.red(`${errCount} error(s)`)} · ${pc.yellow(`${warnCount} warning(s)`)} · ${pc.blue(`${advCount} advisory`)}${baselineDiff ? pc.dim(` (${baselineDiff.baselined.length} baselined, ${baselineDiff.resolved.length} resolved${regressionCount > 0 ? `, ${regressionCount} regression(s)` : ""})`) : ""}`,
          );

          if (activeDiagnostics.length === 0) {
            console.log(`  ${pc.green("✓")} No active Kanon findings.`);
          } else {
            formatDiagnostics(activeDiagnostics);
          }

          if (htmlOutPath) {
            console.log(pc.dim(`\n  HTML report written to ${htmlOutPath}`));
          }
        }

        if (shouldFail) {
          process.exitCode = 1;
        }
      },
    );

  registerV2Commands(program, {
    version,
    assertValidCwd,
    loadConfig,
    loadBaseline,
    writeCacheFiles,
  });

  const origParseAsync = program.parseAsync.bind(program);
  program.parseAsync = (
    argv?: readonly string[],
    parseOptions?: Parameters<Command["parseAsync"]>[1],
  ) => {
    const sourceArgv = argv ?? process.argv;
    const normalized = normalizeInspectArgv(sourceArgv, parseOptions?.from);
    return origParseAsync(normalized, parseOptions);
  };

  return program;
}

function applyExitOverrideRecursively(cmd: Command, structured: boolean): void {
  cmd.exitOverride();
  if (structured) {
    cmd.configureOutput({ writeErr: () => {} });
  }
  for (const child of cmd.commands) {
    applyExitOverrideRecursively(child, structured);
  }
}

/**
 * Top-level CLI runner enforcing the 3-way exit-code contract:
 * - 0: pass
 * - 1: gate failure (errors, or regressions when `--fail-on-regression` is enabled) or inspect not-found
 * - 2: usage, configuration, or runtime error (emits structured ErrorReport JSON in `--json`/`--sarif` mode)
 */
export async function runCli(argv: readonly string[] = process.argv): Promise<void> {
  const structured = argvRequestsStructuredOutput(argv);
  const program = createProgram();
  applyExitOverrideRecursively(program, structured);

  try {
    await program.parseAsync(argv);
  } catch (err) {
    if (err instanceof CommanderError) {
      if (err.exitCode === 0) {
        return;
      }
      const code: KanonErrorCode = "KANON_CONFLICTING_FLAGS";
      const message = err.message.replace(/^error:\s*/i, "").trim();
      if (structured) {
        const envelope: ErrorReport = {
          schemaVersion: CHECK_REPORT_SCHEMA_VERSION,
          error: { code, message },
        };
        console.log(JSON.stringify(envelope, null, 2));
      } else {
        console.error(`${pc.red("✗")} [${code}] ${message}`);
      }
      process.exitCode = 2;
      return;
    }

    const kanonErr =
      err instanceof KanonError
        ? err
        : new KanonError("KANON_RUNTIME_ERROR", err instanceof Error ? err.message : String(err), {
            cause: err,
          });

    if (structured) {
      const envelope: ErrorReport = {
        schemaVersion: CHECK_REPORT_SCHEMA_VERSION,
        error: {
          code: kanonErr.code,
          message: kanonErr.message,
          ...(kanonErr.hint ? { hint: kanonErr.hint } : {}),
        },
      };
      console.log(JSON.stringify(envelope, null, 2));
    } else {
      console.error(`${pc.red("✗")} [${kanonErr.code}] ${kanonErr.message}`);
      if (kanonErr.hint) {
        console.error(`  ${pc.dim("Hint:")} ${kanonErr.hint}`);
      }
      const debugEnv = process.env["DEBUG"] ?? "";
      if (debugEnv.split(/[,\s]+/).some((tok) => tok === "kanon" || tok === "*")) {
        if (kanonErr.stack) {
          console.error(kanonErr.stack);
        }
      }
    }
    process.exitCode = 2;
  }
}
