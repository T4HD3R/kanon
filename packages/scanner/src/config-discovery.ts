import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  ComponentsJsonSchema,
  type KanonConfig,
  KanonConfigSchema,
  TsconfigJsonSchema,
} from "@kanon/core";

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

function isExistingFile(absPath: string): boolean {
  try {
    return statSync(absPath).isFile();
  } catch {
    return false;
  }
}

function isWithinDirectory(rootDir: string, candidateAbs: string): boolean {
  const rel = path.relative(path.resolve(rootDir), path.resolve(candidateAbs));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Strips single-line comments, block comments, and trailing commas from JSONC (e.g. tsconfig.json)
 * in a string-aware pass so string literals containing `//`, `/*`, `,}`, or `,]` are never mutated.
 */
function stripJsonc(raw: string): string {
  let noComments = "";
  let inString = false;
  let escape = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i] ?? "";
    const next = raw[i + 1] ?? "";

    if (inString) {
      noComments += ch;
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
      noComments += ch;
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

    noComments += ch;
    i += 1;
  }

  // Second string-aware pass: drop trailing commas only outside quoted strings
  let out = "";
  inString = false;
  escape = false;
  for (let j = 0; j < noComments.length; j += 1) {
    const ch = noComments[j] ?? "";
    if (inString) {
      out += ch;
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ",") {
      let lookahead = j + 1;
      while (lookahead < noComments.length && /\s/.test(noComments[lookahead] ?? "")) {
        lookahead += 1;
      }
      const nextSig = noComments[lookahead];
      if (nextSig === "}" || nextSig === "]") {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

function parseJsoncFile<T>(
  absPath: string,
  schema: { parse: (input: unknown) => T },
): T | undefined {
  if (!isExistingFile(absPath)) {
    return undefined;
  }
  const raw = readFileSync(absPath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonc(raw));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse ${path.basename(absPath)} at ${absPath}: ${msg}`, {
      cause: err,
    });
  }
  return schema.parse(parsed);
}

function readTsconfigAliases(rootDir: string, tsconfigPath: string, depth = 0): PathAliasMapping[] {
  if (depth > 3 || !isExistingFile(tsconfigPath)) {
    return [];
  }
  const parsed = parseJsoncFile(tsconfigPath, TsconfigJsonSchema);
  if (!parsed) {
    return [];
  }

  const tsconfigDir = path.dirname(tsconfigPath);
  const aliases: PathAliasMapping[] = [];

  if (parsed.compilerOptions?.paths) {
    const baseDir = path.resolve(tsconfigDir, parsed.compilerOptions.baseUrl ?? ".");
    for (const [aliasKey, targetList] of Object.entries(parsed.compilerOptions.paths)) {
      const wildcard = aliasKey.endsWith("*");
      const prefix = wildcard ? aliasKey.slice(0, -1) : aliasKey;
      const targets: string[] = [];
      for (const item of targetList) {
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

  const extendsEntries =
    typeof parsed.extends === "string"
      ? [parsed.extends]
      : Array.isArray(parsed.extends)
        ? parsed.extends
        : [];
  const seen = new Set(aliases.map((a) => `${a.prefix}:${a.wildcard}`));

  for (const extendsRaw of extendsEntries) {
    // Only follow relative extends paths; reject absolute filesystem paths
    if (!extendsRaw.startsWith(".")) {
      continue;
    }
    const candidate = path.resolve(
      tsconfigDir,
      extendsRaw.endsWith(".json") ? extendsRaw : `${extendsRaw}.json`,
    );
    const parentAliases = readTsconfigAliases(rootDir, candidate, depth + 1);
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
    // Support exact barrel-file aliases like `"@acme/ui": ["../../packages/ui/src/index.ts"]`
    if (isExistingFile(abs)) {
      const parentDir = path.dirname(abs);
      if (isExistingDir(parentDir)) {
        return toPosix(path.relative(rootDir, parentDir));
      }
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
  const componentsJson = parseJsoncFile(componentsJsonPath, ComponentsJsonSchema);
  if (componentsJson) {
    detectedSources.push("components.json");

    const cssRaw = componentsJson.tailwind?.css?.trim();
    if (cssRaw && cssRaw.length > 0 && !path.isAbsolute(cssRaw)) {
      const cleanedCss = toPosix(cssRaw.replace(/^\.\//, ""));
      const cssAbs = path.resolve(rootDir, cleanedCss);
      if (isWithinDirectory(rootDir, cssAbs) && isExistingFile(cssAbs)) {
        detectedCss = cleanedCss;
      }
    }

    const uiAlias = componentsJson.aliases?.ui?.trim();
    const compAlias = componentsJson.aliases?.components?.trim();
    const primaryUiAlias = uiAlias ?? (compAlias ? `${toPosix(compAlias)}/ui` : undefined);
    if (primaryUiAlias) {
      uiImportAliases.add(toPosix(primaryUiAlias));
      const resolvedDir = resolveAliasToExistingDir(rootDir, primaryUiAlias, pathAliases);
      if (resolvedDir) {
        detectedUiDir = resolvedDir;
      }
    }
  }

  // 2. Fallback directory & file probing
  if (!detectedCss) {
    detectedCss = CSS_CANDIDATES.find((c) => isExistingFile(path.resolve(rootDir, c)));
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
        const directDir = isExistingFile(direct) ? path.dirname(direct) : direct;
        const nestedUi = path.resolve(directDir, "components/ui");
        const nestedComps = path.resolve(directDir, "components");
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
        if (isExistingDir(directDir)) {
          detectedUiDir = toPosix(path.relative(rootDir, directDir));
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
