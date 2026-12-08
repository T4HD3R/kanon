import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { architectWorkspace } from "@kanon-ui/compiler";
import {
  assertWithinWorkspace,
  atomicWriteFile,
  BaselineSchema,
  DensityLevelSchema,
  KANON_PATHS,
  type KanonConfig,
  KanonConfigSchema,
  KanonError,
  RequiredViewStateSchema,
  SurfaceArchetypeSchema,
  TopologyPresetSchema,
} from "@kanon-ui/core";
import {
  applyBaseline,
  discoverProjectConfig,
  filterDiagnosticsByChangedFiles,
  findWorkspaceRoot,
  getChangedFiles,
  inspectTarget,
  renderAutopsySvg,
  runAutopsy,
  scanRepository,
  scanRepositoryIncremental,
} from "@kanon-ui/scanner";
import { verifyLiveSurface } from "@kanon-ui/verifier";
import { z } from "zod";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolCallResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean | undefined;
}

const ArchitectInputSchema = z.object({
  intent: z
    .string()
    .min(1)
    .describe("Concise UI purpose or screen intent (e.g. 'SQL database desktop workbench')"),
  surface: SurfaceArchetypeSchema.describe(
    "Target physical application surface: desktop-app, dense-workspace, mobile-app, or editorial-web",
  ),
  canon: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Optional Canon ID or local JSON path (linear-precision, macos-vibrancy, ios-tactile, swiss-editorial)",
    ),
  topology: TopologyPresetSchema.optional(),
  density: DensityLevelSchema.optional(),
  primaryHue: z.number().min(0).max(360).optional(),
  viewId: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  forceCanon: z.boolean().optional(),
  restoreShells: z.boolean().optional(),
  cwd: z.string().optional(),
});

const InspectInputSchema = z.object({
  target: z
    .string()
    .min(1)
    .describe(
      "Primitive/Shell/Composite name or export (e.g. Button, DesktopWindowShell) or CSS token (e.g. --primary)",
    ),
  cwd: z.string().optional(),
});

const CheckInputSchema = z.object({
  changedOnly: z.boolean().optional().describe("Only report findings affecting Git-changed files"),
  baseRef: z.string().min(1).optional().describe("Optional Git base ref when changedOnly is true"),
  cwd: z.string().optional(),
});

const AutopsyInputSchema = z.object({
  surface: SurfaceArchetypeSchema.optional(),
  writeSvgPath: z
    .string()
    .min(1)
    .optional()
    .describe("Optional relative path inside workspace to save a 680x380 SVG scorecard"),
  cwd: z.string().optional(),
});

const VerifyInputSchema = z.object({
  url: z.string().min(1).describe("Live local dev server URL (e.g. http://localhost:3000)"),
  viewId: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  routes: z.array(z.string().min(1)).optional(),
  states: z.array(RequiredViewStateSchema).optional(),
  surface: SurfaceArchetypeSchema.optional(),
  allowRemoteUrl: z.boolean().optional(),
  cwd: z.string().optional(),
});

function toCleanJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, { target: "draft-2020-12" }) as Record<string, unknown>;
  const copy = { ...raw };
  delete copy["$schema"];
  return copy;
}

export const KANON_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "kanon_architect",
    description:
      "Compile perceptual OKLCH CSS tokens, scaffold a locked zero-dependency Surface AppShell (DesktopWindowShell, DenseWorkspaceShell, MobileTabSheetShell, SwissEditorialShell), and emit a <350-token blueprint. Call FIRST before building any new app or UI view.",
    inputSchema: toCleanJsonSchema(ArchitectInputSchema),
  },
  {
    name: "kanon_inspect",
    description:
      "Inspect an installed UI primitive, Surface AppShell, composite component, or CSS custom property token on demand (exact import path, exports, slots, static cva/tv variants, light/dark values, and references).",
    inputSchema: toCleanJsonSchema(InspectInputSchema),
  },
  {
    name: "kanon_check",
    description:
      "Run the <80ms incremental AST design-compiler and Anti-Slop gate across the workspace (or Git-changed files) and return structured DiagnosticFix actions.",
    inputSchema: toCleanJsonSchema(CheckInputSchema),
  },
  {
    name: "kanon_autopsy",
    description:
      "Compute a zero-config 0-100 Design Fidelity Score & AI Slop Index across 5 pillars (Surface Physics, Token & Elevation, Structural Hygiene, Typographic & Spatial, Interaction Honesty).",
    inputSchema: toCleanJsonSchema(AutopsyInputSchema),
  },
  {
    name: "kanon_verify",
    description:
      "Run headless Chromium DOM geometry, hit-target, contrast, and density oracles across light/dark themes, viewports, and UI spec states, outputting a WebP Contact Sheet when sharp is installed.",
    inputSchema: toCleanJsonSchema(VerifyInputSchema),
  },
];

function resolveWorkspaceConfig(
  rawCwd: string | undefined,
  defaultCwd: string,
): {
  absCwd: string;
  workspaceRoot: string;
  config: KanonConfig;
} {
  const baseCwd = path.resolve(defaultCwd);
  const allowedBoundary = findWorkspaceRoot(baseCwd);
  const absCwd = rawCwd ? path.resolve(baseCwd, rawCwd) : baseCwd;

  // Enforce workspace containment so MCP tool calls cannot escape the server's configured workspace
  assertWithinWorkspace(allowedBoundary, absCwd, "cwd", { allowRoot: true });
  if (!existsSync(absCwd) || !statSync(absCwd).isDirectory()) {
    throw new KanonError("KANON_INVALID_CWD", `Target directory does not exist: "${absCwd}".`);
  }

  const workspaceRoot = allowedBoundary;
  const configPath = path.resolve(absCwd, KANON_PATHS.config);
  if (existsSync(configPath)) {
    assertWithinWorkspace(workspaceRoot, configPath, KANON_PATHS.config);
    try {
      const parsed = KanonConfigSchema.parse(JSON.parse(readFileSync(configPath, "utf8")));
      return { absCwd, workspaceRoot, config: parsed };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new KanonError("KANON_INVALID_CONFIG", `Invalid ${KANON_PATHS.config}: ${msg}`, {
        cause: err,
      });
    }
  }
  try {
    const discovered = discoverProjectConfig(absCwd);
    return { absCwd, workspaceRoot, config: discovered.config };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new KanonError("KANON_INVALID_CONFIG", msg, { cause: err });
  }
}

/**
 * Executes one of the 5 Kanon MCP tools in-process with zero stdout side effects.
 */
export async function executeKanonMcpTool(
  toolName: string,
  rawArgs: unknown,
  defaultCwd: string = process.cwd(),
): Promise<McpToolCallResult> {
  try {
    switch (toolName) {
      case "kanon_architect": {
        const args = ArchitectInputSchema.parse(rawArgs ?? {});
        const { absCwd, workspaceRoot, config } = resolveWorkspaceConfig(args.cwd, defaultCwd);
        const preScan = await scanRepository(absCwd, config, { expectCssEntry: false });
        const result = await architectWorkspace({
          cwd: absCwd,
          workspaceRoot,
          config,
          intent: args.intent,
          surface: args.surface,
          canonId: args.canon,
          topology: args.topology,
          density: args.density,
          primaryHue: args.primaryHue,
          viewId: args.viewId,
          forceCanon: args.forceCanon,
          restoreShellsOnly: args.restoreShells,
          existingCssTokens: preScan.inventory.cssTokens,
          existingPrimitives: preScan.inventory.primitives,
          appFileCount: preScan.inventory.files.length,
        });

        // Keep `.kanon/.cache/inventory.json` and `context.md` fresh (parity with CLI `kanon architect`)
        const postScan = await scanRepository(absCwd, result.updatedConfig, {
          expectCssEntry: false,
        });
        atomicWriteFile(
          workspaceRoot,
          path.resolve(absCwd, KANON_PATHS.inventory),
          `${JSON.stringify(postScan.inventory, null, 2)}\n`,
          KANON_PATHS.inventory,
        );
        atomicWriteFile(
          workspaceRoot,
          path.resolve(absCwd, KANON_PATHS.context),
          postScan.contextMarkdown,
          KANON_PATHS.context,
        );

        return {
          content: [
            {
              type: "text",
              text: [
                result.blueprintMarkdown.trimEnd(),
                "",
                `Shell File: ${result.shell.entry.file} (${result.shell.mode})`,
                `CSS Patch: ${result.cssPatch.mode} (${result.cssPatch.cssAbsPath})`,
                `Spec: ${result.specPath}`,
              ].join("\n"),
            },
          ],
        };
      }

      case "kanon_inspect": {
        const args = InspectInputSchema.parse(rawArgs ?? {});
        const { absCwd, config } = resolveWorkspaceConfig(args.cwd, defaultCwd);
        const scan = await scanRepositoryIncremental(absCwd, config);
        const inspected = inspectTarget(scan.inventory, scan.diagnostics, args.target, config);
        return {
          content: [{ type: "text", text: JSON.stringify(inspected, null, 2) }],
          isError: inspected.kind === "not-found",
        };
      }

      case "kanon_check": {
        const args = CheckInputSchema.parse(rawArgs ?? {});
        const { absCwd, workspaceRoot, config } = resolveWorkspaceConfig(args.cwd, defaultCwd);
        const scan = await scanRepositoryIncremental(absCwd, config);
        let activeDiagnostics = scan.diagnostics;
        let baselinedCount: number | undefined;
        let resolvedCount: number | undefined;

        const baselinePath = path.resolve(absCwd, KANON_PATHS.baseline);
        if (existsSync(baselinePath)) {
          assertWithinWorkspace(workspaceRoot, baselinePath, KANON_PATHS.baseline);
          let baseline: ReturnType<typeof BaselineSchema.parse>;
          try {
            baseline = BaselineSchema.parse(JSON.parse(readFileSync(baselinePath, "utf8")));
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new KanonError(
              "KANON_INVALID_BASELINE",
              `Invalid ${KANON_PATHS.baseline}: ${msg}`,
              {
                cause: err,
              },
            );
          }
          const diff = applyBaseline(activeDiagnostics, baseline, {
            rootDir: scan.inventory.root,
          });
          activeDiagnostics = diff.active;
          baselinedCount = diff.baselined.length;
          resolvedCount = diff.resolved.length;
        }

        if (args.changedOnly) {
          const changed = getChangedFiles(scan.inventory.root, args.baseRef);
          activeDiagnostics = filterDiagnosticsByChangedFiles(
            activeDiagnostics,
            scan.inventory,
            changed.files,
          );
        }

        const payload = {
          durationMs: scan.inventory.durationMs,
          cacheHits: scan.cacheHits,
          cacheMisses: scan.cacheMisses,
          errors: activeDiagnostics.filter((d) => d.severity === "error").length,
          warnings: activeDiagnostics.filter((d) => d.severity === "warn").length,
          advisories: activeDiagnostics.filter((d) => d.severity === "advisory").length,
          ...(baselinedCount !== undefined
            ? {
                baselined: baselinedCount,
                resolved: resolvedCount ?? 0,
                regressions: activeDiagnostics.filter((d) => d.regression !== undefined).length,
              }
            : {}),
          diagnostics: activeDiagnostics,
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        };
      }

      case "kanon_autopsy": {
        const args = AutopsyInputSchema.parse(rawArgs ?? {});
        const { absCwd, workspaceRoot, config } = resolveWorkspaceConfig(args.cwd, defaultCwd);
        const report = await runAutopsy(absCwd, {
          config,
          surfaceOverride: args.surface,
        });
        if (args.writeSvgPath) {
          const outAbs = path.resolve(absCwd, args.writeSvgPath);
          atomicWriteFile(workspaceRoot, outAbs, renderAutopsySvg(report), "Autopsy SVG");
        }
        return {
          content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
        };
      }

      case "kanon_verify": {
        const args = VerifyInputSchema.parse(rawArgs ?? {});
        const { absCwd, workspaceRoot, config } = resolveWorkspaceConfig(args.cwd, defaultCwd);
        const verifyReport = await verifyLiveSurface({
          url: args.url,
          cwd: absCwd,
          workspaceRoot,
          config,
          viewId: args.viewId,
          routes: args.routes,
          states: args.states,
          surfaceOverride: args.surface,
          allowRemoteUrl: args.allowRemoteUrl,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(verifyReport, null, 2) }],
        };
      }

      default:
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown Kanon MCP tool "${toolName}". Available tools: ${KANON_MCP_TOOLS.map((t) => t.name).join(", ")}.`,
            },
          ],
        };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = err instanceof KanonError ? `[${err.code}] ` : "";
    const hint = err instanceof KanonError && err.hint ? `\nHint: ${err.hint}` : "";
    return {
      isError: true,
      content: [{ type: "text", text: `${code}${message}${hint}` }],
    };
  }
}
