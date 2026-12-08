import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import {
  architectWorkspace,
  listBuiltinCanons,
  loadLockedCanonFromRepo,
  resolveCanon,
  updateShellLockState,
} from "@kanon-ui/compiler";
import {
  type Baseline,
  DensityLevelSchema,
  KANON_PATHS,
  type KanonConfig,
  KanonConfigSchema,
  KanonError,
  normalizeSurfaceArchetype,
  RequiredViewStateSchema,
  type SurfaceArchetype,
  SurfaceArchetypeSchema,
  TopologyPresetSchema,
} from "@kanon-ui/core";
import { startKanonMcpServer } from "@kanon-ui/mcp";
import {
  applyBaseline,
  assertWithinBoundary,
  discoverProjectConfig,
  findWorkspaceRoot,
  inferRepositorySurface,
  KANON_AGENTS_END,
  KANON_AGENTS_START,
  renderAutopsyMarkdown,
  renderAutopsySvg,
  renderAutopsyTerminalCard,
  runAutopsy,
  scanRepository,
  scanRepositoryIncremental,
  syncAgentsDoc,
} from "@kanon-ui/scanner";
import { verifyLiveSurface } from "@kanon-ui/verifier";
import type { Command } from "commander";
import pc from "picocolors";

export interface CliHelpers {
  version: string;
  assertValidCwd: (cwd: string) => string;
  loadConfig: (cwd: string) => KanonConfig;
  loadBaseline: (cwd: string) => Baseline | undefined;
  writeCacheFiles: (
    absCwd: string,
    workspaceRoot: string,
    inventory: unknown,
    contextMarkdown: string,
  ) => void;
}

const BUNDLED_SKILL_FALLBACK = `---
name: kanon
description: Deterministic Design Compiler, Surface Physics Engine, and Anti-Slop UI Harness. Use before creating or editing any frontend UI, desktop app, mobile app, workspace, or web page.
---

# Kanon Design Compiler Workflow

1. Call \`kanon_architect\` (or \`npx kanon-ui architect\`) first before building new apps or screens.
2. Read \`.kanon/.cache/blueprint.md\` and compose the locked Surface AppShell slots from \`src/components/kanon/*\`.
3. Call \`kanon_inspect\` before wiring UI primitives or CSS tokens; never invent raw tags or undefined tokens.
4. Obey Anti-Slop physics: zero Hero banners in app surfaces, max card nesting = 1, \`tabular-nums\` on metrics, zero dead \`onClick\` facades.
5. Run \`kanon_check\` (\`npx kanon-ui check --changed --json\`) and apply structured \`fix\` entries.
`;

function loadBundledSkillMarkdown(): string {
  const candidates = [
    new URL("./skills/kanon/SKILL.md", import.meta.url),
    new URL("../../skills/kanon/SKILL.md", import.meta.url),
    new URL("../../../skills/kanon/SKILL.md", import.meta.url),
  ];
  for (const url of candidates) {
    try {
      if (existsSync(url)) {
        return readFileSync(url, "utf8");
      }
    } catch {
      // Try next candidate
    }
  }
  return BUNDLED_SKILL_FALLBACK;
}

function hasLocalKanonUiDependency(absCwd: string, workspaceRoot: string): boolean {
  for (const dir of [absCwd, workspaceRoot]) {
    const pkgPath = path.join(dir, "package.json");
    if (!existsSync(pkgPath)) {
      continue;
    }
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.dependencies?.["kanon-ui"] || pkg.devDependencies?.["kanon-ui"]) {
        return true;
      }
    } catch {
      // Ignore invalid package.json
    }
  }
  return false;
}

function readJsonObjectOrEmpty(absPath: string): Record<string, unknown> {
  if (!existsSync(absPath)) {
    return {};
  }
  const parsed = JSON.parse(readFileSync(absPath, "utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {};
  }
  return { ...(parsed as Record<string, unknown>) };
}

function isUiRelevantHookFile(filePath: string, designDocName: string): boolean {
  const norm = filePath.replace(/\\/g, "/");
  const base = path.posix.basename(norm);
  if (/\.(?:test|spec|stories)\.[a-z0-9]+$/i.test(base)) {
    return false;
  }
  if (base === path.posix.basename(designDocName)) {
    return true;
  }
  if (norm.includes("/.kanon/") || norm.startsWith(".kanon/")) {
    return !norm.includes(".kanon/.cache/");
  }
  return /\.(?:tsx|jsx|ts|js|css|astro|vue|svelte)$/i.test(base);
}

async function readNonBlockingStdin(timeoutMs = 40): Promise<string> {
  if (process.stdin.isTTY) {
    return "";
  }
  return new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      process.stdin.removeListener("data", onData);
      process.stdin.removeListener("end", onEnd);
      process.stdin.removeListener("error", onEnd);
      try {
        process.stdin.pause();
      } catch {
        // Ignore stream pause errors
      }
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const timer = setTimeout(finish, timeoutMs);
    const onData = (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
    };
    const onEnd = () => {
      clearTimeout(timer);
      finish();
    };
    process.stdin.on("data", onData);
    process.stdin.once("end", onEnd);
    process.stdin.once("error", onEnd);
  });
}

function extractEditedFileFromHookPayload(rawJson: string): string | undefined {
  const trimmed = rawJson.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed["file_path"] === "string") {
      return parsed["file_path"];
    }
    if (typeof parsed["path"] === "string") {
      return parsed["path"];
    }
    const toolInput = parsed["tool_input"] as Record<string, unknown> | undefined;
    if (typeof toolInput?.["file_path"] === "string") {
      return toolInput["file_path"];
    }
    if (typeof toolInput?.["path"] === "string") {
      return toolInput["path"];
    }
    const edits = parsed["edits"];
    if (Array.isArray(edits) && edits.length > 0 && typeof edits[0] === "object" && edits[0]) {
      const firstEdit = edits[0] as Record<string, unknown>;
      if (typeof firstEdit["file_path"] === "string") {
        return firstEdit["file_path"];
      }
    }
  } catch {
    // Ignore non-JSON stdin
  }
  return undefined;
}

export function registerV2Commands(program: Command, helpers: CliHelpers): void {
  // 1. `kanon equip`
  program
    .command("equip")
    .description(
      "One-command Agent Harness setup: configure Surface & Canon, warm cache, and wire MCP + <80ms Hooks + SKILL.md",
    )
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option(
      "--surface <surface>",
      "Target application surface (desktop-app, dense-workspace, mobile-app, editorial-web)",
    )
    .option("--canon <id>", "Compile and lock a Design Canon immediately (e.g. linear-precision)")
    .option("--ide <target>", "IDE harness target: all, claude, or cursor", "all")
    .option("--dry-run", "Preview planned harness files without writing to disk", false)
    .option("--json", "Output structured equip report JSON", false)
    .action(
      async (options: {
        cwd: string;
        surface?: string | undefined;
        canon?: string | undefined;
        ide: string;
        dryRun: boolean;
        json: boolean;
      }) => {
        const absCwd = helpers.assertValidCwd(options.cwd);
        const workspaceRoot = findWorkspaceRoot(absCwd);
        const configPath = path.resolve(absCwd, KANON_PATHS.config);
        const configExisted = existsSync(configPath);
        const discovered = discoverProjectConfig(absCwd);
        let config = configExisted ? helpers.loadConfig(absCwd) : discovered.config;

        const initialScan = await scanRepository(absCwd, config, { expectCssEntry: false });
        const inferredSurface: SurfaceArchetype = options.surface
          ? SurfaceArchetypeSchema.parse(options.surface)
          : configExisted && config.surface !== "workspace"
            ? normalizeSurfaceArchetype(config.surface)
            : inferRepositorySurface(
                absCwd,
                path.resolve(absCwd, config.root),
                initialScan.inventory.files.map((f) => f.file),
              );

        config = KanonConfigSchema.parse({
          ...config,
          surface: inferredSurface,
          ...(options.canon ? { canon: options.canon } : {}),
        });

        const npxFlag = hasLocalKanonUiDependency(absCwd, workspaceRoot) ? "--no-install" : "-y";
        const relSubdir = path.relative(workspaceRoot, absCwd).replace(/\\/g, "/");
        const hasSubdirCwd =
          relSubdir.length > 0 && relSubdir !== "." && !relSubdir.startsWith("..");
        const mcpArgs = hasSubdirCwd
          ? [npxFlag, "kanon-ui", "mcp", "--cwd", relSubdir]
          : [npxFlag, "kanon-ui", "mcp"];
        const hookCwdArg = hasSubdirCwd ? ` --cwd ${relSubdir}` : "";
        const wireClaude = options.ide === "all" || options.ide === "claude";
        const wireCursor =
          options.ide === "cursor" ||
          (options.ide === "all" && existsSync(path.join(workspaceRoot, ".cursor")));
        const touchedFiles: string[] = [KANON_PATHS.config];

        if (options.dryRun) {
          if (options.canon || options.surface) {
            touchedFiles.push(KANON_PATHS.lock, KANON_PATHS.blueprint);
          }
          touchedFiles.push(KANON_PATHS.inventory, KANON_PATHS.context);
          if (wireClaude) {
            touchedFiles.push(".mcp.json", ".claude/settings.json");
          }
          if (wireCursor) {
            touchedFiles.push(".cursor/mcp.json", ".cursor/hooks.json");
          }
          touchedFiles.push(".agents/skills/kanon/SKILL.md", "AGENTS.md");
        } else {
          assertWithinBoundary(workspaceRoot, configPath, KANON_PATHS.config);
          mkdirSync(path.dirname(configPath), { recursive: true });
          writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");

          if (options.canon || options.surface) {
            const arch = await architectWorkspace({
              cwd: absCwd,
              workspaceRoot,
              config,
              surface: inferredSurface,
              canonId: options.canon,
              existingCssTokens: initialScan.inventory.cssTokens,
              existingPrimitives: initialScan.inventory.primitives,
              appFileCount: initialScan.inventory.files.length,
            });
            config = arch.updatedConfig;
            touchedFiles.push(arch.shell.entry.file, KANON_PATHS.lock, KANON_PATHS.blueprint);
          }

          const postScan = await scanRepository(absCwd, config, { expectCssEntry: false });
          helpers.writeCacheFiles(
            absCwd,
            workspaceRoot,
            postScan.inventory,
            postScan.contextMarkdown,
          );
          touchedFiles.push(KANON_PATHS.inventory, KANON_PATHS.context);

          if (wireClaude) {
            const mcpJsonPath = path.join(workspaceRoot, ".mcp.json");
            assertWithinBoundary(workspaceRoot, mcpJsonPath, ".mcp.json");
            const mcpObj = readJsonObjectOrEmpty(mcpJsonPath);
            const mcpServers = {
              ...(mcpObj["mcpServers"] as Record<string, unknown> | undefined),
              kanon: {
                command: "npx",
                args: mcpArgs,
              },
            };
            mcpObj["mcpServers"] = mcpServers;
            writeFileSync(mcpJsonPath, `${JSON.stringify(mcpObj, null, 2)}\n`, "utf8");
            touchedFiles.push(".mcp.json");

            const claudeSettingsPath = path.join(workspaceRoot, ".claude", "settings.json");
            assertWithinBoundary(workspaceRoot, claudeSettingsPath, ".claude/settings.json");
            mkdirSync(path.dirname(claudeSettingsPath), { recursive: true });
            const settingsObj = readJsonObjectOrEmpty(claudeSettingsPath);
            const hooksObj = {
              ...(settingsObj["hooks"] as Record<string, unknown> | undefined),
            };
            const existingPost = Array.isArray(hooksObj["PostToolUse"])
              ? (hooksObj["PostToolUse"] as Array<Record<string, unknown>>).filter(
                  (entry) => !JSON.stringify(entry).includes("kanon-ui hook"),
                )
              : [];
            existingPost.push({
              matcher: "Write|Edit|MultiEdit",
              hooks: [
                {
                  type: "command",
                  command: `npx ${npxFlag} kanon-ui hook --agent claude${hookCwdArg}`,
                },
              ],
            });
            hooksObj["PostToolUse"] = existingPost;
            settingsObj["hooks"] = hooksObj;
            writeFileSync(claudeSettingsPath, `${JSON.stringify(settingsObj, null, 2)}\n`, "utf8");
            touchedFiles.push(".claude/settings.json");
          }

          if (wireCursor) {
            const cursorMcpPath = path.join(workspaceRoot, ".cursor", "mcp.json");
            assertWithinBoundary(workspaceRoot, cursorMcpPath, ".cursor/mcp.json");
            mkdirSync(path.dirname(cursorMcpPath), { recursive: true });
            const cursorMcpObj = readJsonObjectOrEmpty(cursorMcpPath);
            cursorMcpObj["mcpServers"] = {
              ...(cursorMcpObj["mcpServers"] as Record<string, unknown> | undefined),
              kanon: {
                command: "npx",
                args: mcpArgs,
              },
            };
            writeFileSync(cursorMcpPath, `${JSON.stringify(cursorMcpObj, null, 2)}\n`, "utf8");
            touchedFiles.push(".cursor/mcp.json");

            const cursorHooksPath = path.join(workspaceRoot, ".cursor", "hooks.json");
            assertWithinBoundary(workspaceRoot, cursorHooksPath, ".cursor/hooks.json");
            const cursorHooksObj = readJsonObjectOrEmpty(cursorHooksPath);
            const hooksSection = {
              ...(cursorHooksObj["hooks"] as Record<string, unknown> | undefined),
            };
            const existingAfterEdit = Array.isArray(hooksSection["afterFileEdit"])
              ? (hooksSection["afterFileEdit"] as Array<Record<string, unknown>>).filter(
                  (entry) => !JSON.stringify(entry).includes("kanon-ui hook"),
                )
              : [];
            existingAfterEdit.push({
              command: `npx ${npxFlag} kanon-ui hook --agent cursor${hookCwdArg}`,
            });
            hooksSection["afterFileEdit"] = existingAfterEdit;
            cursorHooksObj["version"] = cursorHooksObj["version"] ?? 1;
            cursorHooksObj["hooks"] = hooksSection;
            writeFileSync(cursorHooksPath, `${JSON.stringify(cursorHooksObj, null, 2)}\n`, "utf8");
            touchedFiles.push(".cursor/hooks.json");
          }

          const skillContent = loadBundledSkillMarkdown();
          const agentSkillPath = path.join(workspaceRoot, ".agents", "skills", "kanon", "SKILL.md");
          assertWithinBoundary(workspaceRoot, agentSkillPath, ".agents/skills/kanon/SKILL.md");
          mkdirSync(path.dirname(agentSkillPath), { recursive: true });
          writeFileSync(agentSkillPath, skillContent, "utf8");
          touchedFiles.push(".agents/skills/kanon/SKILL.md");

          const agentsPath = path.resolve(absCwd, "AGENTS.md");
          syncAgentsDoc(agentsPath, { boundaryRoot: workspaceRoot });
          touchedFiles.push("AGENTS.md");
        }

        const payload = {
          root: absCwd,
          workspaceRoot,
          surface: inferredSurface,
          canon: config.canon ?? null,
          dryRun: options.dryRun,
          npxFlag,
          wiredFiles: touchedFiles,
        };

        if (options.json) {
          console.log(JSON.stringify(payload, null, 2));
          return;
        }

        console.log(
          `${pc.bold("kanon equip")} ${options.dryRun ? pc.yellow("(dry-run)") : pc.green("READY")} — surface=${pc.cyan(inferredSurface)}${config.canon ? ` · canon=${pc.cyan(config.canon)}` : ""}`,
        );
        for (const f of touchedFiles) {
          console.log(`  ${pc.green("✓")} ${f}`);
        }
      },
    );

  // 2. `kanon unequip`
  program
    .command("unequip")
    .description(
      "Cleanly remove Kanon MCP server, PostToolUse hooks, and AGENTS.md block without touching user code",
    )
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--json", "Output structured unequip summary JSON", false)
    .action((options: { cwd: string; json: boolean }) => {
      const absCwd = helpers.assertValidCwd(options.cwd);
      const workspaceRoot = findWorkspaceRoot(absCwd);
      const cleaned: string[] = [];

      for (const relMcp of [".mcp.json", ".cursor/mcp.json"]) {
        const mcpAbs = path.join(workspaceRoot, relMcp);
        if (!existsSync(mcpAbs)) continue;
        assertWithinBoundary(workspaceRoot, mcpAbs, relMcp);
        const obj = readJsonObjectOrEmpty(mcpAbs);
        const servers = obj["mcpServers"] as Record<string, unknown> | undefined;
        if (servers && "kanon" in servers) {
          const nextServers = { ...servers };
          delete nextServers["kanon"];
          obj["mcpServers"] = nextServers;
          writeFileSync(mcpAbs, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
          cleaned.push(relMcp);
        }
      }

      const claudeSettingsPath = path.join(workspaceRoot, ".claude", "settings.json");
      if (existsSync(claudeSettingsPath)) {
        assertWithinBoundary(workspaceRoot, claudeSettingsPath, ".claude/settings.json");
        const obj = readJsonObjectOrEmpty(claudeSettingsPath);
        const hooksObj = obj["hooks"] as Record<string, unknown> | undefined;
        if (hooksObj && Array.isArray(hooksObj["PostToolUse"])) {
          const before = hooksObj["PostToolUse"] as unknown[];
          const after = before.filter((e) => !JSON.stringify(e).includes("kanon-ui hook"));
          if (after.length !== before.length) {
            hooksObj["PostToolUse"] = after;
            writeFileSync(claudeSettingsPath, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
            cleaned.push(".claude/settings.json");
          }
        }
      }

      const cursorHooksPath = path.join(workspaceRoot, ".cursor", "hooks.json");
      if (existsSync(cursorHooksPath)) {
        assertWithinBoundary(workspaceRoot, cursorHooksPath, ".cursor/hooks.json");
        const obj = readJsonObjectOrEmpty(cursorHooksPath);
        const hooksObj = obj["hooks"] as Record<string, unknown> | undefined;
        if (hooksObj && Array.isArray(hooksObj["afterFileEdit"])) {
          const before = hooksObj["afterFileEdit"] as unknown[];
          const after = before.filter((e) => !JSON.stringify(e).includes("kanon-ui hook"));
          if (after.length !== before.length) {
            hooksObj["afterFileEdit"] = after;
            writeFileSync(cursorHooksPath, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
            cleaned.push(".cursor/hooks.json");
          }
        }
      }

      const agentSkillPath = path.join(workspaceRoot, ".agents", "skills", "kanon", "SKILL.md");
      if (existsSync(agentSkillPath)) {
        assertWithinBoundary(workspaceRoot, agentSkillPath, ".agents/skills/kanon/SKILL.md");
        rmSync(agentSkillPath, { force: true });
        cleaned.push(".agents/skills/kanon/SKILL.md");
      }

      const agentsPath = path.resolve(absCwd, "AGENTS.md");
      if (existsSync(agentsPath)) {
        assertWithinBoundary(workspaceRoot, agentsPath, "AGENTS.md");
        const raw = readFileSync(agentsPath, "utf8");
        const startIdx = raw.indexOf(KANON_AGENTS_START);
        const endIdx = raw.indexOf(KANON_AGENTS_END);
        if (startIdx >= 0 && endIdx > startIdx) {
          const stripped = `${raw.slice(0, startIdx).trimEnd()}\n${raw.slice(endIdx + KANON_AGENTS_END.length).trimStart()}`;
          writeFileSync(agentsPath, `${stripped.trim()}\n`, "utf8");
          cleaned.push("AGENTS.md");
        }
      }

      if (options.json) {
        console.log(JSON.stringify({ root: absCwd, cleaned }, null, 2));
        return;
      }
      console.log(
        `${pc.bold("kanon unequip")} — removed Kanon harness from ${cleaned.length} file(s).`,
      );
    });

  // 3. `kanon architect`
  program
    .command("architect")
    .description(
      "Compile perceptual OKLCH tokens, emit locked Surface AppShell TSX, and generate <350-token blueprint.md",
    )
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--intent <text>", "Concise application or screen purpose")
    .option(
      "--surface <surface>",
      "Target physical surface (desktop-app, dense-workspace, mobile-app, editorial-web)",
    )
    .option("--canon <id>", "Design Canon ID or path (e.g. linear-precision, macos-vibrancy)")
    .option("--topology <preset>", "Explicit topology preset override")
    .option("--density <level>", "Explicit density override (compact, comfortable, spacious)")
    .option("--hue <degrees>", "Override primary brand OKLCH hue angle [0..360]")
    .option("--view <id>", "View spec identifier", "main")
    .option("--force-canon", "Overwrite Brownfield CSS tokens with compiled Canon tokens", false)
    .option("--restore-shells", "Restore locked AppShells from canonical template", false)
    .option("--json", "Output structured compilation result JSON", false)
    .action(
      async (options: {
        cwd: string;
        intent?: string | undefined;
        surface?: string | undefined;
        canon?: string | undefined;
        topology?: string | undefined;
        density?: string | undefined;
        hue?: string | undefined;
        view: string;
        forceCanon: boolean;
        restoreShells: boolean;
        json: boolean;
      }) => {
        const absCwd = helpers.assertValidCwd(options.cwd);
        const workspaceRoot = findWorkspaceRoot(absCwd);
        const config = helpers.loadConfig(absCwd);
        const preScan = await scanRepository(absCwd, config, { expectCssEntry: false });

        const parsedSurface = options.surface
          ? SurfaceArchetypeSchema.parse(options.surface)
          : undefined;
        const parsedTopology = options.topology
          ? TopologyPresetSchema.parse(options.topology)
          : undefined;
        const parsedDensity = options.density
          ? DensityLevelSchema.parse(options.density)
          : undefined;
        const parsedHue = options.hue !== undefined ? Number(options.hue) : undefined;
        if (
          parsedHue !== undefined &&
          (!Number.isFinite(parsedHue) || parsedHue < 0 || parsedHue > 360)
        ) {
          throw new KanonError(
            "KANON_CONFLICTING_FLAGS",
            "--hue must be a number between 0 and 360.",
          );
        }

        const result = await architectWorkspace({
          cwd: absCwd,
          workspaceRoot,
          config,
          intent: options.intent,
          surface: parsedSurface,
          canonId: options.canon,
          topology: parsedTopology,
          density: parsedDensity,
          primaryHue: parsedHue,
          viewId: options.view,
          forceCanon: options.forceCanon,
          restoreShellsOnly: options.restoreShells,
          existingCssTokens: preScan.inventory.cssTokens,
          existingPrimitives: preScan.inventory.primitives,
          appFileCount: preScan.inventory.files.length,
        });

        const postScan = await scanRepository(absCwd, result.updatedConfig, {
          expectCssEntry: false,
        });
        helpers.writeCacheFiles(
          absCwd,
          workspaceRoot,
          postScan.inventory,
          postScan.contextMarkdown,
        );

        if (options.json) {
          console.log(
            JSON.stringify(
              {
                surface: result.surface,
                canonId: result.canon.id,
                canonMode: result.canonMode,
                cssPatchMode: result.cssPatch.mode,
                shellFile: result.shell.entry.file,
                shellMode: result.shell.mode,
                structuralAstHash: result.shell.entry.structuralAstHash,
                specPath: result.specPath,
                blueprintPath: result.blueprintPath,
                blueprintBytes: Buffer.byteLength(result.blueprintMarkdown, "utf8"),
              },
              null,
              2,
            ),
          );
          return;
        }

        console.log(
          `${pc.bold("kanon architect")} ${pc.green("COMPILED")} — surface=${pc.cyan(result.surface)} · canon=${pc.cyan(result.canon.id)} (${result.canonMode})`,
        );
        console.log(`  ${pc.green("✓")} CSS tokens: ${result.cssPatch.mode} (${config.cssEntry})`);
        console.log(
          `  ${pc.green("✓")} Locked AppShell: ${pc.cyan(result.shell.entry.file)} (${result.shell.mode})`,
        );
        console.log(
          `  ${pc.green("✓")} Blueprint: ${pc.cyan(result.blueprintPath)} (${Buffer.byteLength(result.blueprintMarkdown, "utf8")} bytes)`,
        );
      },
    );

  // 4. `kanon canon` (`list | use | add | verify`)
  const canonCmd = program
    .command("canon")
    .description("Manage Design Canons (built-in MIT Flagship Canons and local JSON manifests)");

  canonCmd
    .command("list")
    .description("List available built-in MIT Flagship Canons and active workspace lock")
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--json", "Output JSON array", false)
    .action((options: { cwd: string; json: boolean }) => {
      const absCwd = helpers.assertValidCwd(options.cwd);
      const workspaceRoot = findWorkspaceRoot(absCwd);
      const locked = loadLockedCanonFromRepo(absCwd, workspaceRoot);
      const builtins = listBuiltinCanons();

      if (options.json) {
        console.log(
          JSON.stringify(
            {
              activeLockedCanon: locked?.id ?? null,
              builtins: builtins.map((c) => ({
                id: c.id,
                name: c.name,
                tagline: c.tagline,
                recommendedSurfaces: c.recommendedSurfaces,
                defaultTopology: c.defaultTopology,
                defaultDensity: c.defaultDensity,
                source: c.provenance.source,
              })),
            },
            null,
            2,
          ),
        );
        return;
      }

      console.log(pc.bold("Built-in MIT Flagship Canons:"));
      for (const c of builtins) {
        const activeBadge = locked?.id === c.id ? pc.green(" [ACTIVE]") : "";
        console.log(
          `  • ${pc.cyan(c.id)}${activeBadge} — ${c.tagline} (${c.recommendedSurfaces.join(", ")})`,
        );
      }
      if (locked && !builtins.some((b) => b.id === locked.id)) {
        console.log(
          `\nLocked Local Canon: ${pc.cyan(locked.id)} (${locked.provenance.source}, v${locked.provenance.version})`,
        );
      }
    });

  canonCmd
    .command("use")
    .argument("<id>", "Canon ID or local manifest path")
    .description("Activate a Canon and re-compile workspace CSS tokens & Surface AppShell")
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--force", "Force overwrite Brownfield CSS tokens", false)
    .option("--json", "Output JSON summary", false)
    .action(async (id: string, options: { cwd: string; force: boolean; json: boolean }) => {
      const absCwd = helpers.assertValidCwd(options.cwd);
      const workspaceRoot = findWorkspaceRoot(absCwd);
      const config = helpers.loadConfig(absCwd);
      const preScan = await scanRepository(absCwd, config, { expectCssEntry: false });
      const res = await architectWorkspace({
        cwd: absCwd,
        workspaceRoot,
        config,
        canonId: id,
        forceCanon: options.force,
        existingCssTokens: preScan.inventory.cssTokens,
        existingPrimitives: preScan.inventory.primitives,
        appFileCount: preScan.inventory.files.length,
      });
      const postScan = await scanRepository(absCwd, res.updatedConfig, { expectCssEntry: false });
      helpers.writeCacheFiles(absCwd, workspaceRoot, postScan.inventory, postScan.contextMarkdown);

      if (options.json) {
        console.log(
          JSON.stringify(
            {
              canonId: res.canon.id,
              surface: res.surface,
              cssPatchMode: res.cssPatch.mode,
              shellFile: res.shell.entry.file,
            },
            null,
            2,
          ),
        );
        return;
      }
      console.log(
        `${pc.green("✓")} Activated Canon ${pc.cyan(res.canon.id)} (${res.cssPatch.mode})`,
      );
    });

  canonCmd
    .command("add")
    .argument("<idOrPath>", "Built-in Canon ID or local JSON manifest path inside workspace")
    .description("Validate and lock a built-in or local Canon manifest into .kanon/canon.json")
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--json", "Output resolved Canon manifest JSON", false)
    .action((idOrPath: string, options: { cwd: string; json: boolean }) => {
      const absCwd = helpers.assertValidCwd(options.cwd);
      const workspaceRoot = findWorkspaceRoot(absCwd);
      const canon = resolveCanon({
        idOrPath,
        cwd: absCwd,
        workspaceRoot,
        persistLock: true,
      });
      if (options.json) {
        console.log(JSON.stringify(canon, null, 2));
        return;
      }
      console.log(
        `${pc.green("✓")} Locked Canon ${pc.cyan(canon.id)} (${canon.provenance.source}) in ${KANON_PATHS.canon}`,
      );
    });

  canonCmd
    .command("verify")
    .description("Validate .kanon/canon.json against CanonManifestSchema")
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--json", "Output verification JSON", false)
    .action((options: { cwd: string; json: boolean }) => {
      const absCwd = helpers.assertValidCwd(options.cwd);
      const workspaceRoot = findWorkspaceRoot(absCwd);
      const canon = loadLockedCanonFromRepo(absCwd, workspaceRoot);
      if (!canon) {
        throw new KanonError("KANON_INVALID_CANON", `No ${KANON_PATHS.canon} found in workspace.`);
      }
      if (options.json) {
        console.log(
          JSON.stringify(
            {
              valid: true,
              canonId: canon.id,
              source: canon.provenance.source,
              version: canon.provenance.version,
            },
            null,
            2,
          ),
        );
        return;
      }
      console.log(
        `${pc.green("✓")} ${KANON_PATHS.canon} (${canon.id}, v${canon.provenance.version}) is valid.`,
      );
    });

  // 5. `kanon unlock`
  program
    .command("unlock")
    .argument("[shell]", "Optional shellId or filename (defaults to all locked shells)")
    .description(
      "Human escape hatch: unlock Surface AppShell physics in .kanon/lock.json (or --relock after intentional edits)",
    )
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--relock", "Re-compute structural AST hash and re-lock edited shell(s)", false)
    .option("--json", "Output updated lock entries JSON", false)
    .action(
      (shellArg: string | undefined, options: { cwd: string; relock: boolean; json: boolean }) => {
        const absCwd = helpers.assertValidCwd(options.cwd);
        const workspaceRoot = findWorkspaceRoot(absCwd);
        const config = helpers.loadConfig(absCwd);
        const rootDir = path.resolve(absCwd, config.root);
        const updated = updateShellLockState({
          cwd: absCwd,
          rootDir,
          workspaceRoot,
          targetShell: shellArg,
          relock: options.relock,
        });
        if (options.json) {
          console.log(
            JSON.stringify(
              { action: options.relock ? "relocked" : "unlocked", shells: updated },
              null,
              2,
            ),
          );
          return;
        }
        console.log(
          `${pc.green("✓")} ${options.relock ? "Re-locked" : "Unlocked"} ${updated.length} Surface AppShell(s) in ${KANON_PATHS.lock}.`,
        );
      },
    );

  // 6. `kanon autopsy`
  program
    .command("autopsy")
    .description(
      "Zero-config 0-100 Design Fidelity & AI Slop Index scorecard across any React + Tailwind repository",
    )
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option(
      "--surface <surface>",
      "Override auto-inferred surface (desktop-app, dense-workspace, mobile-app, editorial-web)",
    )
    .option("--json", "Output AutopsyReport JSON", false)
    .option("--markdown", "Output Markdown summary table for GitHub PRs", false)
    .option(
      "--svg [path]",
      "Write a 680x380 SVG diagnostic card (defaults to .kanon/.cache/autopsy.svg)",
    )
    .action(
      async (options: {
        cwd: string;
        surface?: string | undefined;
        json: boolean;
        markdown: boolean;
        svg?: boolean | string | undefined;
      }) => {
        if (options.json && options.markdown) {
          throw new KanonError(
            "KANON_CONFLICTING_FLAGS",
            "Cannot combine --json and --markdown on kanon autopsy.",
          );
        }
        const absCwd = helpers.assertValidCwd(options.cwd);
        const workspaceRoot = findWorkspaceRoot(absCwd);
        const hasConfig = existsSync(path.resolve(absCwd, KANON_PATHS.config));
        const config = hasConfig ? helpers.loadConfig(absCwd) : undefined;
        const surfaceOverride = options.surface
          ? SurfaceArchetypeSchema.parse(options.surface)
          : undefined;

        const report = await runAutopsy(absCwd, {
          config,
          surfaceOverride,
        });

        let svgPathWritten: string | undefined;
        if (options.svg !== undefined && options.svg !== false) {
          const outAbs =
            typeof options.svg === "string"
              ? path.resolve(absCwd, options.svg)
              : path.resolve(absCwd, KANON_PATHS.cacheDir, "autopsy.svg");
          assertWithinBoundary(workspaceRoot, outAbs, "Autopsy SVG");
          mkdirSync(path.dirname(outAbs), { recursive: true });
          writeFileSync(outAbs, renderAutopsySvg(report), "utf8");
          svgPathWritten = outAbs;
        }

        if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else if (options.markdown) {
          console.log(renderAutopsyMarkdown(report));
        } else {
          process.stdout.write(renderAutopsyTerminalCard(report));
          if (svgPathWritten) {
            console.log(pc.dim(`  SVG scorecard saved to ${svgPathWritten}`));
          }
        }
      },
    );

  // 7. `kanon hook`
  program
    .command("hook")
    .description(
      "Silent <80ms incremental PostToolUse/afterFileEdit compile gate (0 bytes on pass, concise stderr fix block + exit 2 on regression)",
    )
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option("--agent <agent>", "Host agent flavor (claude or cursor)", "claude")
    .option("--stdin-payload <json>", "Inline hook payload JSON (for testing)")
    .action(async (options: { cwd: string; agent: string; stdinPayload?: string | undefined }) => {
      const agentFlavor = options.agent.toLowerCase();
      if (agentFlavor !== "claude" && agentFlavor !== "cursor") {
        throw new KanonError(
          "KANON_CONFLICTING_FLAGS",
          `Invalid --agent value "${options.agent}". Expected "claude" or "cursor".`,
        );
      }
      const absCwd = helpers.assertValidCwd(options.cwd);
      const config = helpers.loadConfig(absCwd);
      const rawStdin =
        options.stdinPayload !== undefined ? options.stdinPayload : await readNonBlockingStdin(40);
      const editedFile = extractEditedFileFromHookPayload(rawStdin);

      if (editedFile && !isUiRelevantHookFile(editedFile, config.designDoc)) {
        return;
      }

      const scan = await scanRepositoryIncremental(absCwd, config);
      const baseline = helpers.loadBaseline(absCwd);
      let activeDiagnostics = scan.diagnostics;
      if (baseline) {
        activeDiagnostics = applyBaseline(activeDiagnostics, baseline, {
          rootDir: scan.inventory.root,
        }).active;
      }

      let blocking = activeDiagnostics.filter(
        (d) => d.severity === "error" || d.regression !== undefined,
      );

      // When a specific source file was edited (not global CSS/config/lock/design-doc), scope hook
      // feedback to that file so unrelated legacy errors in other files do not block clean edits.
      if (editedFile) {
        const editedAbs = path.isAbsolute(editedFile)
          ? editedFile
          : path.resolve(absCwd, editedFile);
        const editedRel = path.relative(scan.inventory.root, editedAbs).replace(/\\/g, "/");
        const isGlobalContractEdit =
          editedRel.endsWith(".css") ||
          editedRel.includes(".kanon/") ||
          path.posix.basename(editedRel) === path.posix.basename(config.designDoc);
        if (!isGlobalContractEdit && !editedRel.startsWith("..")) {
          blocking = blocking.filter(
            (d) =>
              d.file === editedRel || (d.locations?.some((loc) => loc.file === editedRel) ?? false),
          );
        }
      }

      if (blocking.length === 0) {
        // Strict 0-byte silent pass so clean edits consume zero LLM context tokens!
        return;
      }

      const shown = blocking.slice(0, 5);
      const lines: string[] = [
        `[kanon:${agentFlavor}] UI Compile Gate blocked ${blocking.length} regression(s) (${scan.inventory.durationMs}ms):`,
      ];
      for (let i = 0; i < shown.length; i += 1) {
        const d = shown[i];
        if (!d) continue;
        lines.push(
          `${i + 1}. ${d.severity.toUpperCase()} ${d.ruleId} at ${d.file}:${d.line}`,
          `   ${d.message}`,
        );
        if (d.fix) {
          lines.push(`   FIX: ${d.fix.summary}`);
        }
      }
      if (blocking.length > shown.length) {
        lines.push(`... +${blocking.length - shown.length} more (run: npx kanon-ui check --json)`);
      }
      process.stderr.write(`${lines.join("\n")}\n`);
      process.exitCode = 2;
    });

  // 8. `kanon mcp`
  program
    .command("mcp")
    .description("Start the zero-dependency newline-delimited JSON-RPC 2.0 stdio MCP Server")
    .option("--cwd <dir>", "Default target workspace directory", ".")
    .action(async (options: { cwd: string }) => {
      const absCwd = helpers.assertValidCwd(options.cwd);
      const server = startKanonMcpServer({
        version: helpers.version,
        defaultCwd: absCwd,
      });
      await server.done;
    });

  // 9. `kanon verify <url>`
  program
    .command("verify")
    .argument("<url>", "Running local dev server URL (e.g. http://localhost:3000)")
    .description(
      "Run headless Chromium DOM geometry, hit-target, contrast & density verification via optional playwright-core + sharp",
    )
    .option("--cwd <dir>", "Target frontend directory", ".")
    .option(
      "--view <id>",
      "View identifier for Contact Sheet filename and .kanon/specs/<id>.json",
      "main",
    )
    .option("--route <routes...>", "Additional same-origin relative routes to verify")
    .option(
      "--states <states...>",
      "Override UI states to verify (defaults to .kanon/specs/<view>.json or ready)",
    )
    .option(
      "--surface <surface>",
      "Override target surface archetype for viewport/oracle selection",
    )
    .option("--allow-remote", "Allow verifying non-localhost HTTP/HTTPS origins", false)
    .option("--json", "Output VerificationReport JSON", false)
    .action(
      async (
        url: string,
        options: {
          cwd: string;
          view: string;
          route?: string[] | undefined;
          states?: string[] | undefined;
          surface?: string | undefined;
          allowRemote: boolean;
          json: boolean;
        },
      ) => {
        const absCwd = helpers.assertValidCwd(options.cwd);
        const workspaceRoot = findWorkspaceRoot(absCwd);
        const config = helpers.loadConfig(absCwd);
        const parsedSurface = options.surface
          ? SurfaceArchetypeSchema.parse(options.surface)
          : undefined;
        const parsedStates = options.states?.map((s) => RequiredViewStateSchema.parse(s));

        const report = await verifyLiveSurface({
          url,
          cwd: absCwd,
          workspaceRoot,
          config,
          viewId: options.view,
          routes: options.route,
          states: parsedStates,
          surfaceOverride: parsedSurface,
          allowRemoteUrl: options.allowRemote,
        });

        if (options.json) {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log(
            `${pc.bold("kanon verify")} ${report.passed ? pc.green("PASS") : pc.red("FAIL")} — ${report.violations.length} DOM geometry violation(s)`,
          );
          for (const v of report.violations.slice(0, 10)) {
            console.log(`  • [${v.oracle}] ${v.message}${v.selector ? ` (${v.selector})` : ""}`);
          }
          if (report.contactSheetPath) {
            console.log(`  ${pc.dim("Contact Sheet:")} ${pc.cyan(report.contactSheetPath)}`);
          }
        }

        if (!report.passed) {
          process.exitCode = 1;
        }
      },
    );
}
