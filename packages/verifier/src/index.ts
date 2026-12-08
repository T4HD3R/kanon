import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertWithinWorkspace,
  KANON_PATHS,
  type KanonConfig,
  KanonError,
  normalizeSurfaceArchetype,
  type RequiredViewState,
  type SurfaceArchetype,
  UiSpecSchema,
} from "@kanon-ui/core";
import {
  buildContactSheetWebp,
  type ContactSheetCell,
  type ContactSheetGridPlan,
  computeContactSheetGrid,
  renderCellHeaderSvg,
  type SharpFactoryLike,
  type SharpPipelineLike,
} from "./contact-sheet.js";
import {
  BROWSER_DOM_SNAPSHOT_SCRIPT,
  type ClippedPaneMeasurement,
  computeRgbaContrastRatio,
  type DomGeometrySnapshot,
  type EvaluateSnapshotContext,
  evaluateDomGeometrySnapshot,
  type GeometryOracleId,
  type GeometryViolation,
  getViewportsForSurface,
  type InteractiveControlMeasurement,
  type TextContrastMeasurement,
  type ViewportSpec,
} from "./geometry-oracle.js";

export {
  BROWSER_DOM_SNAPSHOT_SCRIPT,
  buildContactSheetWebp,
  type ClippedPaneMeasurement,
  type ContactSheetCell,
  type ContactSheetGridPlan,
  computeContactSheetGrid,
  computeRgbaContrastRatio,
  type DomGeometrySnapshot,
  type EvaluateSnapshotContext,
  evaluateDomGeometrySnapshot,
  type GeometryOracleId,
  type GeometryViolation,
  getViewportsForSurface,
  type InteractiveControlMeasurement,
  renderCellHeaderSvg,
  type SharpFactoryLike,
  type SharpPipelineLike,
  type TextContrastMeasurement,
  type ViewportSpec,
};

export type PlaywrightContextOptions = {
  viewport?: { width: number; height: number } | undefined;
  isMobile?: boolean | undefined;
  hasTouch?: boolean | undefined;
  colorScheme?: "light" | "dark" | undefined;
};

export interface PlaywrightPageLike {
  setViewportSize?: ((size: { width: number; height: number }) => Promise<void>) | undefined;
  emulateMedia?: ((opts: { colorScheme: "light" | "dark" }) => Promise<void>) | undefined;
  goto: (url: string, opts?: { waitUntil?: string; timeout?: number }) => Promise<unknown>;
  evaluate: <T>(pageFunctionOrScript: string) => Promise<T>;
  screenshot: (opts?: { type?: "png"; fullPage?: boolean }) => Promise<Buffer>;
  close: () => Promise<void>;
}

export interface PlaywrightContextLike {
  newPage: () => Promise<PlaywrightPageLike>;
  close: () => Promise<void>;
}

export interface PlaywrightBrowserLike {
  newContext: (opts?: PlaywrightContextOptions) => Promise<PlaywrightContextLike>;
  close: () => Promise<void>;
}

export interface PlaywrightDriverLike {
  launchChromium: () => Promise<PlaywrightBrowserLike>;
}

export interface VerifyLiveSurfaceOptions {
  url: string;
  cwd: string;
  workspaceRoot?: string | undefined;
  config: KanonConfig;
  viewId?: string | undefined;
  routes?: readonly string[] | undefined;
  states?: readonly string[] | undefined;
  allowRemoteUrl?: boolean | undefined;
  surfaceOverride?: SurfaceArchetype | undefined;
  playwrightDriver?: PlaywrightDriverLike | undefined;
  sharpFactory?: SharpFactoryLike | undefined;
}

export interface VerificationCellReport {
  route: string;
  theme: "light" | "dark";
  viewport: string;
  state: string;
  passed: boolean;
  violations: GeometryViolation[];
}

export interface VerificationReport {
  schemaVersion: 1;
  passed: boolean;
  surface: SurfaceArchetype;
  baseUrl: string;
  cellsEvaluated: number;
  violations: GeometryViolation[];
  cells: VerificationCellReport[];
  contactSheetPath?: string | undefined;
}

const VIEW_ID_PATTERN = /^[a-z0-9-]+$/i;

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "[::1]"
  );
}

/**
 * Validates that a verification base URL uses http(s) and points to a loopback host
 * unless `allowRemoteUrl` is explicitly enabled.
 */
export function validateVerifyUrl(rawUrl: string, allowRemoteUrl = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (err) {
    throw new KanonError("KANON_UNSAFE_URL", `Invalid verification URL "${rawUrl}".`, {
      hint: "Provide a valid http:// or https:// URL (for example http://localhost:3000).",
      cause: err,
    });
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new KanonError(
      "KANON_UNSAFE_URL",
      `Disallowed protocol "${parsed.protocol}" in verification URL "${rawUrl}". Only http: and https: are allowed.`,
      { hint: "Use an http:// or https:// dev server URL." },
    );
  }

  if (!allowRemoteUrl && !isLoopbackHost(parsed.hostname)) {
    throw new KanonError(
      "KANON_UNSAFE_URL",
      `Refusing to open non-loopback verification host "${parsed.hostname}" without explicit opt-in.`,
      {
        hint: "Use a loopback URL (localhost, 127.0.0.1, [::1]) or pass allowRemoteUrl: true explicitly.",
      },
    );
  }

  return parsed;
}

/**
 * Resolves a verification route against a validated base URL and guarantees
 * the target stays on the exact same origin with http(s) protocol.
 */
export function buildTargetUrl(
  baseUrl: string,
  route: string,
  state: string,
  allowRemoteUrl = false,
): string {
  const base = validateVerifyUrl(baseUrl, allowRemoteUrl);
  let resolved: URL;
  try {
    resolved = new URL(route, base);
  } catch (err) {
    throw new KanonError("KANON_UNSAFE_URL", `Invalid verification route "${route}".`, {
      hint: 'Pass a relative route path such as "/" or "/settings".',
      cause: err,
    });
  }

  if (
    (resolved.protocol !== "http:" && resolved.protocol !== "https:") ||
    resolved.origin !== base.origin
  ) {
    throw new KanonError(
      "KANON_UNSAFE_URL",
      `Verification route "${route}" resolves to "${resolved.origin}" (${resolved.protocol}), which escapes base origin "${base.origin}".`,
      { hint: "Keep all verification routes on the same origin as the base URL." },
    );
  }

  if (state !== "ready") {
    resolved.searchParams.set("__kanon_state", state);
  }
  return resolved.toString();
}

function validateViewId(viewId: string): string {
  if (!VIEW_ID_PATTERN.test(viewId)) {
    throw new KanonError(
      "KANON_CONFLICTING_FLAGS",
      `Invalid viewId "${viewId}". View IDs may only contain ASCII letters, digits, and hyphens.`,
      { hint: 'Use a slug such as "main", "dashboard", or "billing-settings".' },
    );
  }
  return viewId;
}

/**
 * Loads unique required view states from `.kanon/specs/<viewId>.json` when present,
 * enforcing workspace boundary checks and UiSpec schema validation.
 */
export function loadStatesFromUiSpec(
  cwd: string,
  workspaceRoot: string,
  viewId: string,
): RequiredViewState[] | undefined {
  const safeViewId = validateViewId(viewId);
  const specPath = path.resolve(cwd, KANON_PATHS.specsDir, `${safeViewId}.json`);
  assertWithinWorkspace(workspaceRoot, specPath, "UI spec");
  if (!existsSync(specPath)) {
    return undefined;
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(readFileSync(specPath, "utf8"));
  } catch (err) {
    throw new KanonError("KANON_INVALID_CONFIG", `Failed to parse UI spec JSON at "${specPath}".`, {
      cause: err,
    });
  }

  const specResult = UiSpecSchema.safeParse(parsedRaw);
  if (!specResult.success) {
    throw new KanonError(
      "KANON_INVALID_CONFIG",
      `Invalid UI spec at "${specPath}": ${specResult.error.issues.map((i) => i.message).join("; ")}`,
      { cause: specResult.error },
    );
  }

  const seen = new Set<RequiredViewState>();
  const states: RequiredViewState[] = [];
  for (const entry of specResult.data.stateMatrix) {
    if (!seen.has(entry.state)) {
      seen.add(entry.state);
      states.push(entry.state);
    }
  }
  return states.length > 0 ? states : undefined;
}

async function importOptionalPeer<T>(pkgName: string, cwd: string): Promise<T> {
  let resolvedFromCwd: string | undefined;
  try {
    const req = createRequire(path.join(cwd, "package.json"));
    resolvedFromCwd = req.resolve(pkgName);
  } catch {
    resolvedFromCwd = undefined;
  }

  if (resolvedFromCwd) {
    try {
      return (await import(pathToFileURL(resolvedFromCwd).href)) as T;
    } catch (err) {
      throw new KanonError(
        "KANON_VERIFIER_NOT_INSTALLED",
        `Failed to load optional peer dependency "${pkgName}" resolved from "${resolvedFromCwd}".`,
        {
          hint: "Reinstall with: pnpm add -D playwright-core sharp",
          cause: err,
        },
      );
    }
  }

  try {
    return (await import(pkgName)) as T;
  } catch (err) {
    throw new KanonError(
      "KANON_VERIFIER_NOT_INSTALLED",
      `Optional peer dependency "${pkgName}" is not installed.`,
      {
        hint: "Install with: pnpm add -D playwright-core sharp",
        cause: err,
      },
    );
  }
}

async function loadDefaultPlaywrightDriver(cwd: string): Promise<PlaywrightDriverLike> {
  const pkgName = ["playwright", "core"].join("-");
  type PlaywrightChromium = {
    launch: (opts?: Record<string, unknown>) => Promise<PlaywrightBrowserLike>;
  };
  const mod = await importOptionalPeer<{
    chromium?: PlaywrightChromium;
    default?: { chromium?: PlaywrightChromium };
  }>(pkgName, cwd);

  const chromium = mod.chromium ?? mod.default?.chromium;
  if (!chromium) {
    throw new KanonError(
      "KANON_VERIFIER_NOT_INSTALLED",
      '"playwright-core" did not expose chromium launcher.',
    );
  }
  return {
    launchChromium: async () => {
      try {
        return await chromium.launch({ headless: true });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const isMissingBinary =
          /executable doesn't exist|download new browsers|playwright install|failed to launch|enoent/i.test(
            message,
          );
        if (isMissingBinary) {
          throw new KanonError(
            "KANON_VERIFIER_NOT_INSTALLED",
            `Chromium binary for "playwright-core" is missing or could not be launched: ${message}`,
            {
              hint: "Install Chromium with: npx playwright-core install chromium",
              cause: err,
            },
          );
        }
        throw err;
      }
    },
  };
}

async function tryLoadSharpFactory(cwd: string): Promise<SharpFactoryLike | undefined> {
  const pkgName = "sharp";
  try {
    const mod = await importOptionalPeer<{ default?: SharpFactoryLike }>(pkgName, cwd);
    return typeof mod.default === "function" ? mod.default : undefined;
  } catch {
    return undefined;
  }
}

function buildThemeSyncScript(theme: "light" | "dark"): string {
  return `(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", ${theme === "dark"});
    root.setAttribute("data-theme", "${theme}");
    return new Promise((resolve) => {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)));
      } else {
        resolve(undefined);
      }
    });
  })()`;
}

async function runTasksSequentially(
  tasks: ReadonlyArray<() => Promise<void>>,
  index = 0,
): Promise<void> {
  const task = tasks[index];
  if (!task) {
    return;
  }
  await task();
  await runTasksSequentially(tasks, index + 1);
}

/**
 * Executes multi-state, multi-theme, multi-viewport live browser DOM geometry verification
 * and generates a labeled WebP Contact Sheet under `.kanon/.cache/verify/<viewId>-sheet.webp`.
 */
export async function verifyLiveSurface(
  options: VerifyLiveSurfaceOptions,
): Promise<VerificationReport> {
  const allowRemoteUrl = options.allowRemoteUrl === true;
  const viewId = validateViewId(options.viewId ?? "main");
  const workspaceRoot = options.workspaceRoot ?? options.cwd;
  const surface = options.surfaceOverride ?? normalizeSurfaceArchetype(options.config.surface);
  const viewports = getViewportsForSurface(surface);
  const routes = options.routes && options.routes.length > 0 ? options.routes : ["/"];
  const specStates =
    options.states && options.states.length > 0
      ? undefined
      : loadStatesFromUiSpec(options.cwd, workspaceRoot, viewId);
  const states =
    options.states && options.states.length > 0
      ? options.states
      : specStates && specStates.length > 0
        ? specStates
        : ["ready"];
  const themes: ReadonlyArray<"light" | "dark"> = ["light", "dark"];

  // Validate base URL, every target route, and output path before launching Chromium
  validateVerifyUrl(options.url, allowRemoteUrl);
  const cellTargets = new Map<string, string>();
  for (const route of routes) {
    for (const state of states) {
      cellTargets.set(
        `${route}\0${state}`,
        buildTargetUrl(options.url, route, state, allowRemoteUrl),
      );
    }
  }

  const verifyDir = path.resolve(options.cwd, KANON_PATHS.verifyDir);
  const outAbs = path.join(verifyDir, `${viewId}-sheet.webp`);
  assertWithinWorkspace(workspaceRoot, verifyDir, "verification directory", { allowRoot: true });
  assertWithinWorkspace(workspaceRoot, outAbs, "verification contact sheet");

  const driver = options.playwrightDriver ?? (await loadDefaultPlaywrightDriver(options.cwd));
  const sharpFactory = options.sharpFactory ?? (await tryLoadSharpFactory(options.cwd));

  const browser = await driver.launchChromium();
  const allViolations: GeometryViolation[] = [];
  const cellReports: VerificationCellReport[] = [];
  const contactCells: ContactSheetCell[] = [];

  try {
    const tasks: Array<() => Promise<void>> = [];
    for (const route of routes) {
      for (const viewport of viewports) {
        for (const theme of themes) {
          for (const state of states) {
            const targetUrl =
              cellTargets.get(`${route}\0${state}`) ??
              buildTargetUrl(options.url, route, state, allowRemoteUrl);
            tasks.push(async () => {
              const context = await browser.newContext({
                viewport: { width: viewport.width, height: viewport.height },
                isMobile: viewport.isMobile,
                hasTouch: viewport.hasTouch,
                colorScheme: theme,
              });
              try {
                const page = await context.newPage();
                try {
                  await page.goto(targetUrl, { waitUntil: "load", timeout: 15000 });
                  await page.evaluate(buildThemeSyncScript(theme));

                  const snapshot = await page.evaluate<DomGeometrySnapshot>(
                    BROWSER_DOM_SNAPSHOT_SCRIPT,
                  );
                  const violations = evaluateDomGeometrySnapshot(snapshot, {
                    surface,
                    theme,
                    viewport,
                    route,
                    state,
                  });
                  const hasErrors = violations.some((v) => v.severity === "error");
                  const pngBuffer = await page.screenshot({ type: "png", fullPage: false });

                  allViolations.push(...violations);
                  cellReports.push({
                    route,
                    theme,
                    viewport: viewport.id,
                    state,
                    passed: !hasErrors,
                    violations,
                  });
                  contactCells.push({
                    label: `${theme.toUpperCase()} · ${viewport.id} · ${state.toUpperCase()} · ${route}`,
                    passed: !hasErrors,
                    width: viewport.width,
                    height: viewport.height,
                    pngBuffer,
                  });
                } finally {
                  await page.close();
                }
              } finally {
                await context.close();
              }
            });
          }
        }
      }
    }
    await runTasksSequentially(tasks);
  } finally {
    await browser.close();
  }

  let contactSheetPath: string | undefined;
  if (sharpFactory && contactCells.length > 0) {
    assertWithinWorkspace(workspaceRoot, verifyDir, "verification directory", { allowRoot: true });
    assertWithinWorkspace(workspaceRoot, outAbs, "verification contact sheet");
    mkdirSync(verifyDir, { recursive: true });
    const webpBuf = await buildContactSheetWebp(contactCells, sharpFactory);
    writeFileSync(outAbs, webpBuf);
    contactSheetPath = outAbs;
  }

  const hasAnyError = allViolations.some((v) => v.severity === "error");
  return {
    schemaVersion: 1,
    passed: !hasAnyError,
    surface,
    baseUrl: options.url,
    cellsEvaluated: cellReports.length,
    violations: allViolations,
    cells: cellReports,
    ...(contactSheetPath ? { contactSheetPath } : {}),
  };
}
