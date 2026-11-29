import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { type KanonConfig, KanonConfigSchema } from "@kanon/core";

export interface PathAliasMapping {
  /** Prefix before optional `*` (e.g. `@/` for `@/*`, or `@acme/ui` for exact match). */
  prefix: string;
  /** Whether the alias uses wildcard suffix `*`. */
  wildcard: boolean;
  /** Resolved target directory/file prefixes relative to rootDir (POSIX slashes). */
  targets: string[];
}

export interface DiscoveredProjectConfig {
  config: KanonConfig;
  pathAliases: PathAliasMapping[];
  detectedSources: string[];
}

const CSS_CANDIDATES = [
  "src/styles/global.css",
  "src/app/globals.css",
  "app/globals.css",
  "src/index.css",
  "src/globals.css",
  "styles/globals.css",
  "styles/global.css",
];

const UI_DIR_CANDIDATES = [
  "src/components/ui",
  "components/ui",
  "app/components/ui",
  "src/ui",
  "ui",
];

const DESIGN_DOC_CANDIDATES = ["DESIGN.md", "docs/DESIGN.md", "design.md"];

function toPosix(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

function isExistingDir(absPath: string): boolean {
  try {
    return statSync(absPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Strips single-line comments, block comments, and trailing commas from JSONC (e.g. tsconfig.json)
 * while preserving string literals intact.
 */
function stripJsonc(raw: string): string {
  let out = "";
  let inString = false;
  let escape = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i] ?? "";
    const next = raw[i + 1] ?? "";

    if (inString) {
      out += ch;
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  // Remove trailing commas before `}` or `]` outside strings
  return out.replace(/,(\s*[}\]])/g, "$1");
}

function parseJsoncFile(absPath: string): Record<string, unknown> | undefined {
  if (!existsSync(absPath)) {
    return undefined;
  }
  try {
    const raw = readFileSync(absPath, "utf8");
    const parsed: unknown = JSON.parse(stripJsonc(raw));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function readTsconfigAliases(rootDir: string, tsconfigPath: string, depth = 0): PathAliasMapping[] {
  if (depth > 3 || !existsSync(tsconfigPath)) {
    return [];
  }
  const parsed = parseJsoncFile(tsconfigPath);
  if (!parsed) {
    return [];
  }

  const tsconfigDir = path.dirname(tsconfigPath);
  const aliases: PathAliasMapping[] = [];

  const compilerOptions = parsed["compilerOptions"];
  if (compilerOptions && typeof compilerOptions === "object" && !Array.isArray(compilerOptions)) {
    const opts = compilerOptions as Record<string, unknown>;
    const baseUrlRaw = typeof opts["baseUrl"] === "string" ? opts["baseUrl"] : ".";
    const baseDir = path.resolve(tsconfigDir, baseUrlRaw);
    const pathsObj = opts["paths"];

    if (pathsObj && typeof pathsObj === "object" && !Array.isArray(pathsObj)) {
      for (const [aliasKey, targetList] of Object.entries(pathsObj as Record<string, unknown>)) {
        if (!Array.isArray(targetList)) {
          continue;
        }
        const wildcard = aliasKey.endsWith("*");
        const prefix = wildcard ? aliasKey.slice(0, -1) : aliasKey;
        const targets: string[] = [];
        for (const item of targetList) {
          if (typeof item !== "string") {
            continue;
          }
          const cleaned = item.endsWith("*") ? item.slice(0, -1) : item;
          const absTarget = path.resolve(baseDir, cleaned);
          const relTarget = toPosix(path.relative(rootDir, absTarget));
          targets.push(relTarget || ".");
        }
        if (targets.length > 0) {
          aliases.push({ prefix, wildcard, targets });
        }
      }
    }
  }

  const extendsRaw = parsed["extends"];
  if (
    typeof extendsRaw === "string" &&
    (extendsRaw.startsWith(".") || extendsRaw.startsWith("/"))
  ) {
    const candidate = path.resolve(
      tsconfigDir,
      extendsRaw.endsWith(".json") ? extendsRaw : `${extendsRaw}.json`,
    );
    const parentAliases = readTsconfigAliases(rootDir, candidate, depth + 1);
    const seen = new Set(aliases.map((a) => `${a.prefix}:${a.wildcard}`));
    for (const parent of parentAliases) {
      const key = `${parent.prefix}:${parent.wildcard}`;
      if (!seen.has(key)) {
        aliases.push(parent);
        seen.add(key);
      }
    }
  }

  return aliases;
}

/**
 * Loads TypeScript `compilerOptions.paths` mappings from `tsconfig.json` / `tsconfig.app.json`.
 */
export function loadPathAliases(rootDir: string): PathAliasMapping[] {
  const candidates = ["tsconfig.json", "tsconfig.app.json", "jsconfig.json"];
  const merged: PathAliasMapping[] = [];
  const seen = new Set<string>();

  for (const name of candidates) {
    const loaded = readTsconfigAliases(rootDir, path.resolve(rootDir, name));
    for (const mapping of loaded) {
      const key = `${mapping.prefix}:${mapping.wildcard}`;
      if (!seen.has(key)) {
        merged.push(mapping);
        seen.add(key);
      }
    }
  }

  return merged.toSorted((a, b) => b.prefix.length - a.prefix.length);
}

/**
 * Resolves a TS path alias specifier (e.g. `@/components/ui`) into candidate relative paths.
 */
export function resolveAliasSpecifier(
  specifier: string,
  aliases: readonly PathAliasMapping[],
): string[] {
  const normSpec = specifier.replace(/\\/g, "/");
  const resolved: string[] = [];

  for (const mapping of aliases) {
    if (mapping.wildcard) {
      if (normSpec.startsWith(mapping.prefix)) {
        const rest = normSpec.slice(mapping.prefix.length);
        for (const target of mapping.targets) {
          const joined = target === "." ? rest : `${target}/${rest}`;
          resolved.push(toPosix(joined.replace(/\/+/g, "/")));
        }
      }
    } else if (normSpec === mapping.prefix) {
      for (const target of mapping.targets) {
        resolved.push(toPosix(target));
      }
    }
  }

  return resolved;
}

function resolveAliasToExistingDir(
  rootDir: string,
  aliasSpec: string,
  aliases: readonly PathAliasMapping[],
): string | undefined {
  const candidates = resolveAliasSpecifier(aliasSpec, aliases);
  // Fallback heuristic when tsconfig paths are absent (e.g. `@/components/ui` -> `src/components/ui` or `components/ui`)
  if (candidates.length === 0 && /^[@~]\//.test(aliasSpec)) {
    const stripped = aliasSpec.slice(2);
    candidates.push(`src/${stripped}`, stripped);
  }

  for (const rel of candidates) {
    const abs = path.resolve(rootDir, rel);
    if (isExistingDir(abs)) {
      return toPosix(path.relative(rootDir, abs));
    }
  }
  return undefined;
}

function detectIncludePatterns(rootDir: string, uiDir?: string): string[] {
  if (isExistingDir(path.resolve(rootDir, "src"))) {
    return ["src/**/*.{ts,tsx,js,jsx,astro}"];
  }

  const topLevelRoots = ["app", "components", "pages", "lib", "features", "modules"].filter((dir) =>
    isExistingDir(path.resolve(rootDir, dir)),
  );
  if (topLevelRoots.length > 0) {
    return topLevelRoots.map((dir) => `${dir}/**/*.{ts,tsx,js,jsx,astro}`);
  }

  if (uiDir && !uiDir.startsWith("..")) {
    const firstSeg = uiDir.split("/")[0];
    if (firstSeg && isExistingDir(path.resolve(rootDir, firstSeg))) {
      return [`${firstSeg}/**/*.{ts,tsx,js,jsx,astro}`];
    }
  }

  return ["src/**/*.{ts,tsx,js,jsx,astro}"];
}

/**
 * Discovers sensible zero-config Kanon settings by reading shadcn `components.json`,
 * `tsconfig.json` path aliases, and standard React/Next.js/Vite/Astro directory layouts.
 */
export function discoverProjectConfig(cwd: string): DiscoveredProjectConfig {
  const rootDir = path.resolve(cwd);
  const detectedSources: string[] = [];
  const pathAliases = loadPathAliases(rootDir);
  if (pathAliases.length > 0) {
    detectedSources.push("tsconfig.json");
  }

  let detectedCss: string | undefined;
  let detectedUiDir: string | undefined;
  const uiImportAliases = new Set<string>();

  // 1. Official shadcn/ui components.json
  const componentsJsonPath = path.resolve(rootDir, "components.json");
  const componentsJson = parseJsoncFile(componentsJsonPath);
  if (componentsJson) {
    detectedSources.push("components.json");

    const tailwind = componentsJson["tailwind"];
    if (tailwind && typeof tailwind === "object" && !Array.isArray(tailwind)) {
      const cssRaw = (tailwind as Record<string, unknown>)["css"];
      if (typeof cssRaw === "string" && cssRaw.trim().length > 0) {
        const cleanedCss = toPosix(cssRaw.trim().replace(/^\.\//, ""));
        if (existsSync(path.resolve(rootDir, cleanedCss))) {
          detectedCss = cleanedCss;
        }
      }
    }

    const aliases = componentsJson["aliases"];
    if (aliases && typeof aliases === "object" && !Array.isArray(aliases)) {
      const aliasObj = aliases as Record<string, unknown>;
      const uiAlias = typeof aliasObj["ui"] === "string" ? aliasObj["ui"].trim() : undefined;
      const compAlias =
        typeof aliasObj["components"] === "string" ? aliasObj["components"].trim() : undefined;

      const primaryUiAlias = uiAlias ?? (compAlias ? `${toPosix(compAlias)}/ui` : undefined);
      if (primaryUiAlias) {
        uiImportAliases.add(toPosix(primaryUiAlias));
        const resolvedDir = resolveAliasToExistingDir(rootDir, primaryUiAlias, pathAliases);
        if (resolvedDir) {
          detectedUiDir = resolvedDir;
        }
      }
    }
  }

  // 2. Fallback directory & file probing
  if (!detectedCss) {
    detectedCss = CSS_CANDIDATES.find((c) => existsSync(path.resolve(rootDir, c)));
  }

  if (!detectedUiDir) {
    detectedUiDir = UI_DIR_CANDIDATES.find((c) => isExistingDir(path.resolve(rootDir, c)));
  }

  // Also check monorepo sibling UI packages via tsconfig path aliases (e.g. `@acme/ui/*` -> `../../packages/ui/src/*`)
  if (!detectedUiDir) {
    for (const mapping of pathAliases) {
      if (!/(?:^|[/-])ui(?:\/|$)/.test(mapping.prefix)) {
        continue;
      }
      for (const target of mapping.targets) {
        const direct = path.resolve(rootDir, target);
        const nestedUi = path.resolve(direct, "components/ui");
        const nestedComps = path.resolve(direct, "components");
        if (isExistingDir(nestedUi)) {
          detectedUiDir = toPosix(path.relative(rootDir, nestedUi));
          uiImportAliases.add(toPosix(mapping.prefix));
          break;
        }
        if (isExistingDir(nestedComps)) {
          detectedUiDir = toPosix(path.relative(rootDir, nestedComps));
          uiImportAliases.add(toPosix(mapping.prefix));
          break;
        }
        if (isExistingDir(direct)) {
          detectedUiDir = toPosix(path.relative(rootDir, direct));
          uiImportAliases.add(toPosix(mapping.prefix));
          break;
        }
      }
      if (detectedUiDir) {
        break;
      }
    }
  }

  const detectedDoc = DESIGN_DOC_CANDIDATES.find((c) => existsSync(path.resolve(rootDir, c)));
  const include = detectIncludePatterns(rootDir, detectedUiDir);

  const partial: Record<string, unknown> = {
    include,
  };
  if (detectedCss) {
    partial["cssEntry"] = detectedCss;
  }
  if (detectedUiDir) {
    partial["uiDir"] = detectedUiDir;
  }
  if (detectedDoc) {
    partial["designDoc"] = detectedDoc;
  }
  if (uiImportAliases.size > 0) {
    partial["uiImportAliases"] = [...uiImportAliases].toSorted();
  }

  return {
    config: KanonConfigSchema.parse(partial),
    pathAliases,
    detectedSources,
  };
}
