import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  ComponentsJsonSchema,
  type KanonConfig,
  KanonConfigSchema,
  TsconfigJsonSchema,
} from "@kanon-ui/core";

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
  workspaceRoot: string;
  cssDeclared: boolean;
}

const CSS_CANDIDATES = [
  "src/styles/global.css",
  "src/styles/globals.css",
  "src/styles/index.css",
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

/**
 * Resolves a path by canonicalizing its deepest existing ancestor via `realpathSync.native`
 * so symlink escapes cannot bypass boundary containment.
 */
export function resolveRealPath(targetPath: string): string {
  const abs = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let cursor = abs;

  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return abs;
    }
    missingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }

  let realAncestor: string;
  try {
    realAncestor = realpathSync.native(cursor);
  } catch {
    realAncestor = cursor;
  }

  return missingSegments.length > 0 ? path.join(realAncestor, ...missingSegments) : realAncestor;
}

/**
 * Ensures a filesystem path to be read or mutated stays strictly inside `boundaryRoot`.
 */
export function assertWithinBoundary(
  boundaryRoot: string,
  targetAbsPath: string,
  label = "file",
): void {
  const realRoot = resolveRealPath(boundaryRoot);
  const realTarget = resolveRealPath(targetAbsPath);
  const rel = path.relative(realRoot, realTarget);
  if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(
      `Refusing to access ${label} outside repository boundary: "${targetAbsPath}" is outside "${realRoot}".`,
    );
  }
}

export function isWithinDirectory(rootDir: string, candidateAbs: string): boolean {
  const realRoot = resolveRealPath(rootDir);
  const realCand = resolveRealPath(candidateAbs);
  const rel = path.relative(realRoot, realCand);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function isWithinOrEqualDirectory(rootDir: string, candidateAbs: string): boolean {
  const realRoot = resolveRealPath(rootDir);
  const realCand = resolveRealPath(candidateAbs);
  const rel = path.relative(realRoot, realCand);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function packageJsonHasWorkspaces(pkgPath: string): boolean {
  if (!isExistingFile(pkgPath)) {
    return false;
  }
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { workspaces?: unknown };
    return Boolean(
      Array.isArray(parsed.workspaces) ||
      (parsed.workspaces && typeof parsed.workspaces === "object"),
    );
  } catch {
    return false;
  }
}

/**
 * Detects the enclosing monorepo workspace or Git root for `startDir` so apps inside
 * `apps/web` can safely reference sibling packages like `../../packages/ui` while
 * still enforcing strict repository boundary containment.
 */
export function findWorkspaceRoot(startDir: string): string {
  const absStart = path.resolve(startDir);
  const realStart = resolveRealPath(absStart);
  const realTmp = resolveRealPath(os.tmpdir());
  const insideTmp = realStart === realTmp || realStart.startsWith(`${realTmp}${path.sep}`);

  let cursor = absStart;
  let workspaceMarker: string | undefined;

  for (let depth = 0; depth < 25; depth += 1) {
    if (insideTmp && resolveRealPath(cursor) === realTmp) {
      break;
    }

    if (
      !workspaceMarker &&
      (isExistingFile(path.join(cursor, "pnpm-workspace.yaml")) ||
        isExistingFile(path.join(cursor, "turbo.json")) ||
        isExistingFile(path.join(cursor, "nx.json")) ||
        packageJsonHasWorkspaces(path.join(cursor, "package.json")))
    ) {
      workspaceMarker = cursor;
    }

    if (
      !workspaceMarker &&
      isExistingDir(path.join(cursor, "apps")) &&
      isExistingDir(path.join(cursor, "packages"))
    ) {
      const relFromCursor = toPosix(path.relative(cursor, absStart));
      if (relFromCursor.startsWith("apps/") || relFromCursor.startsWith("packages/")) {
        workspaceMarker = cursor;
      }
    }

    if (existsSync(path.join(cursor, ".git"))) {
      return workspaceMarker ?? cursor;
    }

    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }

  return workspaceMarker ?? absStart;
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

function resolveTsconfigExtends(tsconfigPath: string, extendsRaw: string): string | undefined {
  if (path.isAbsolute(extendsRaw) || /^[a-zA-Z]:/.test(extendsRaw)) {
    return undefined;
  }

  const tsconfigDir = path.dirname(tsconfigPath);
  if (extendsRaw.startsWith(".")) {
    const candidates = extendsRaw.endsWith(".json")
      ? [path.resolve(tsconfigDir, extendsRaw)]
      : [
          path.resolve(tsconfigDir, `${extendsRaw}.json`),
          path.resolve(tsconfigDir, extendsRaw, "tsconfig.json"),
        ];
    return candidates.find(isExistingFile);
  }

  // Package-based extends (e.g. `@workspace/typescript-config/nextjs.json`)
  const req = createRequire(tsconfigPath);
  const specCandidates = extendsRaw.endsWith(".json")
    ? [extendsRaw]
    : [extendsRaw, `${extendsRaw}.json`, `${extendsRaw}/tsconfig.json`];
  for (const spec of specCandidates) {
    try {
      const resolved = req.resolve(spec);
      if (isExistingFile(resolved)) {
        return resolved;
      }
    } catch {
      // Uninstalled or unresolved package config; try next candidate
    }
  }
  return undefined;
}

function readTsconfigAliases(rootDir: string, tsconfigPath: string, depth = 0): PathAliasMapping[] {
  if (depth > 4 || !isExistingFile(tsconfigPath)) {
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
    const candidate = resolveTsconfigExtends(tsconfigPath, extendsRaw);
    if (!candidate) {
      continue;
    }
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

interface WorkspaceUiPackageInfo {
  packageName: string;
  uiDirRel?: string;
  importAlias?: string;
  cssRel?: string;
}

function readJsonSafe(absPath: string): Record<string, unknown> | undefined {
  if (!isExistingFile(absPath)) {
    return undefined;
  }
  try {
    return JSON.parse(readFileSync(absPath, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function parseBarePackageSpecifier(
  specifier: string,
): { pkgName: string; subpath: string } | undefined {
  const norm = specifier.replace(/\\/g, "/").trim();
  if (!norm || norm.startsWith(".") || norm.startsWith("/")) {
    return undefined;
  }
  const parts = norm.split("/");
  if (norm.startsWith("@")) {
    if (parts.length < 2 || !parts[0] || !parts[1]) {
      return undefined;
    }
    const pkgName = `${parts[0]}/${parts[1]}`;
    const rest = parts.slice(2).join("/");
    return { pkgName, subpath: rest ? `./${rest}` : "." };
  }
  if (!parts[0]) {
    return undefined;
  }
  const rest = parts.slice(1).join("/");
  return { pkgName: parts[0], subpath: rest ? `./${rest}` : "." };
}

function extractExportTargetString(entry: unknown): string | undefined {
  if (typeof entry === "string") {
    return entry;
  }
  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    const rec = entry as Record<string, unknown>;
    for (const key of ["style", "default", "import", "require"]) {
      const val = extractExportTargetString(rec[key]);
      if (val) {
        return val;
      }
    }
  }
  return undefined;
}

function resolveSubpathFromPackageExports(
  pkgDir: string,
  exportsField: unknown,
  subpath: string,
): string | undefined {
  if (!exportsField || typeof exportsField !== "object" || Array.isArray(exportsField)) {
    return undefined;
  }
  const exportsMap = exportsField as Record<string, unknown>;
  const direct = extractExportTargetString(exportsMap[subpath]);
  if (direct) {
    const abs = path.resolve(pkgDir, direct);
    if (isExistingFile(abs) && abs.toLowerCase().endsWith(".css")) {
      return abs;
    }
  }

  // Wildcard subpath exports (e.g. `"./*": "./src/*"`)
  for (const [pattern, rawTarget] of Object.entries(exportsMap)) {
    const starIdx = pattern.indexOf("*");
    if (starIdx === -1) {
      continue;
    }
    const prefix = pattern.slice(0, starIdx);
    const suffix = pattern.slice(starIdx + 1);
    if (
      subpath.length < prefix.length + suffix.length ||
      !subpath.startsWith(prefix) ||
      !subpath.endsWith(suffix)
    ) {
      continue;
    }
    const matched = subpath.slice(prefix.length, subpath.length - suffix.length);
    const targetTemplate = extractExportTargetString(rawTarget);
    if (!targetTemplate) {
      continue;
    }
    const resolvedRel = targetTemplate.replace("*", matched);
    const abs = path.resolve(pkgDir, resolvedRel);
    if (isExistingFile(abs) && abs.toLowerCase().endsWith(".css")) {
      return abs;
    }
  }

  return undefined;
}

export interface WorkspacePackageManifestEntry {
  name: string;
  dir: string;
  exportsField: unknown;
}

function listWorkspacePackageEntries(
  workspaceRoot: string,
  cache?: Map<string, WorkspacePackageManifestEntry[]>,
): WorkspacePackageManifestEntry[] {
  const cacheKey = resolveRealPath(workspaceRoot);
  const cached = cache?.get(cacheKey);
  if (cached) {
    return cached;
  }

  const collected: WorkspacePackageManifestEntry[] = [];
  const searchRoots = ["packages", "apps"]
    .map((dir) => path.join(workspaceRoot, dir))
    .filter(isExistingDir);

  for (const containerDir of searchRoots) {
    let entries: string[];
    try {
      entries = readdirSync(containerDir);
    } catch {
      continue;
    }

    for (const entry of entries) {
      const pkgDir = path.join(containerDir, entry);
      if (!isWithinDirectory(workspaceRoot, pkgDir)) {
        continue;
      }
      const pkgJson = readJsonSafe(path.join(pkgDir, "package.json"));
      const pkgName = typeof pkgJson?.["name"] === "string" ? pkgJson["name"] : undefined;
      if (!pkgName) {
        continue;
      }
      collected.push({
        name: pkgName,
        dir: pkgDir,
        exportsField: pkgJson?.["exports"],
      });
    }
  }

  cache?.set(cacheKey, collected);
  return collected;
}

/**
 * Resolves a bare workspace package CSS `@import` (e.g. `@coss/ui/globals.css`) directly
 * from `workspaceRoot/packages/*` (or `apps/*`) without requiring `node_modules` to be installed.
 */
export function resolveWorkspacePackageCss(
  specifier: string,
  workspaceRoot: string,
  cache?: Map<string, WorkspacePackageManifestEntry[]>,
): string | undefined {
  const parsed = parseBarePackageSpecifier(specifier);
  if (!parsed) {
    return undefined;
  }

  const packages = listWorkspacePackageEntries(workspaceRoot, cache);
  for (const pkg of packages) {
    if (pkg.name !== parsed.pkgName) {
      continue;
    }

    const fromExports = resolveSubpathFromPackageExports(pkg.dir, pkg.exportsField, parsed.subpath);
    if (
      fromExports &&
      isWithinDirectory(workspaceRoot, fromExports) &&
      resolveRealPath(fromExports).toLowerCase().endsWith(".css")
    ) {
      return fromExports;
    }

    const relSubpath = parsed.subpath === "." ? "" : parsed.subpath.replace(/^\.\//, "");
    const probePaths =
      relSubpath.length > 0
        ? [
            relSubpath,
            relSubpath.endsWith(".css") ? relSubpath : `${relSubpath}.css`,
            `src/${relSubpath}`,
            `src/styles/${relSubpath}`,
            `styles/${relSubpath}`,
          ]
        : CSS_CANDIDATES;

    for (const rel of probePaths) {
      const cand = path.resolve(pkg.dir, rel);
      if (
        isWithinDirectory(workspaceRoot, cand) &&
        resolveRealPath(cand).toLowerCase().endsWith(".css") &&
        isExistingFile(cand)
      ) {
        return cand;
      }
    }
  }

  return undefined;
}

function discoverWorkspaceUiPackage(
  rootDir: string,
  workspaceRoot: string,
): WorkspaceUiPackageInfo | undefined {
  if (resolveRealPath(rootDir) === resolveRealPath(workspaceRoot)) {
    return undefined;
  }

  const appPkg = readJsonSafe(path.join(rootDir, "package.json"));
  const deps: Record<string, string> = {
    ...(appPkg?.["dependencies"] as Record<string, string> | undefined),
    ...(appPkg?.["devDependencies"] as Record<string, string> | undefined),
  };

  const packagesDir = path.join(workspaceRoot, "packages");
  if (!isExistingDir(packagesDir)) {
    return undefined;
  }

  let entries: string[];
  try {
    entries = readdirSync(packagesDir);
  } catch {
    return undefined;
  }

  const uiPkgCandidates: Array<{ name: string; dir: string; pkg: Record<string, unknown> }> = [];
  for (const entry of entries) {
    const pkgDir = path.join(packagesDir, entry);
    const pkgJson = readJsonSafe(path.join(pkgDir, "package.json"));
    const pkgName = typeof pkgJson?.["name"] === "string" ? pkgJson["name"] : undefined;
    if (!pkgName || !pkgJson) {
      continue;
    }
    const isReferenced = Object.hasOwn(deps, pkgName);
    const looksLikeUi = /(?:^|[/-])ui$/.test(pkgName) || entry === "ui";
    if (isReferenced && looksLikeUi) {
      uiPkgCandidates.unshift({ name: pkgName, dir: pkgDir, pkg: pkgJson });
    } else if (looksLikeUi) {
      uiPkgCandidates.push({ name: pkgName, dir: pkgDir, pkg: pkgJson });
    }
  }

  for (const cand of uiPkgCandidates) {
    if (!isWithinDirectory(workspaceRoot, cand.dir)) {
      continue;
    }
    const uiDirCandidate = [
      { rel: "src/components/ui", aliasSuffix: "/components/ui" },
      { rel: "src/components", aliasSuffix: "/components" },
      { rel: "components/ui", aliasSuffix: "/components/ui" },
      { rel: "components", aliasSuffix: "/components" },
      { rel: "src/ui", aliasSuffix: "/ui" },
    ].find((c) => isExistingDir(path.join(cand.dir, c.rel)));

    const cssCandidate = CSS_CANDIDATES.find((c) => isExistingFile(path.join(cand.dir, c)));

    if (!uiDirCandidate && !cssCandidate) {
      continue;
    }

    const exportsField = cand.pkg["exports"] as Record<string, unknown> | undefined;
    let importAlias = cand.name;
    if (uiDirCandidate) {
      const hasSubpathExport =
        exportsField &&
        (Object.hasOwn(exportsField, `.${uiDirCandidate.aliasSuffix}/*`) ||
          Object.hasOwn(exportsField, "./*"));
      if (hasSubpathExport) {
        importAlias = `${cand.name}${uiDirCandidate.aliasSuffix}`;
      }
    }

    return {
      packageName: cand.name,
      ...(uiDirCandidate
        ? {
            uiDirRel: toPosix(path.relative(rootDir, path.join(cand.dir, uiDirCandidate.rel))),
            importAlias,
          }
        : {}),
      ...(cssCandidate
        ? { cssRel: toPosix(path.relative(rootDir, path.join(cand.dir, cssCandidate))) }
        : {}),
    };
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
 * `tsconfig.json` path aliases, monorepo workspace packages, and standard directory layouts.
 */
export function discoverProjectConfig(cwd: string): DiscoveredProjectConfig {
  const rootDir = path.resolve(cwd);
  const workspaceRoot = findWorkspaceRoot(rootDir);
  const detectedSources: string[] = [];
  const pathAliases = loadPathAliases(rootDir);
  if (pathAliases.length > 0) {
    detectedSources.push("tsconfig.json");
  }

  let detectedCss: string | undefined;
  let detectedUiDir: string | undefined;
  let cssDeclared = false;
  const uiImportAliases = new Set<string>();

  // 1. Official shadcn/ui components.json
  const componentsJsonPath = path.resolve(rootDir, "components.json");
  const componentsJson = parseJsoncFile(componentsJsonPath, ComponentsJsonSchema);
  if (componentsJson) {
    detectedSources.push("components.json");

    const cssRaw = componentsJson.tailwind?.css?.trim();
    if (cssRaw && cssRaw.length > 0 && !path.isAbsolute(cssRaw)) {
      cssDeclared = true;
      const cleanedCss = toPosix(cssRaw.replace(/^\.\//, ""));
      const cssAbs = path.resolve(rootDir, cleanedCss);
      if (isWithinDirectory(workspaceRoot, cssAbs) && isExistingFile(cssAbs)) {
        detectedCss = toPosix(path.relative(rootDir, cssAbs));
      } else if (isWithinDirectory(workspaceRoot, cssAbs)) {
        // Preserve explicitly declared path even when missing so kanon/missing-css-entry can flag it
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

  // 3. Monorepo sibling UI packages via tsconfig path aliases (e.g. `@acme/ui/*` -> `../../packages/ui/src/*`)
  if (!detectedUiDir) {
    for (const mapping of pathAliases) {
      if (!/(?:^|[/-])ui(?:\/|$)/.test(mapping.prefix)) {
        continue;
      }
      const basePrefix = toPosix(mapping.prefix);
      for (const target of mapping.targets) {
        const direct = path.resolve(rootDir, target);
        const directDir = isExistingFile(direct) ? path.dirname(direct) : direct;
        const nestedUi = path.resolve(directDir, "components/ui");
        const nestedComps = path.resolve(directDir, "components");
        if (isExistingDir(nestedUi)) {
          detectedUiDir = toPosix(path.relative(rootDir, nestedUi));
          uiImportAliases.add(mapping.wildcard ? `${basePrefix}/components/ui` : basePrefix);
          break;
        }
        if (isExistingDir(nestedComps)) {
          detectedUiDir = toPosix(path.relative(rootDir, nestedComps));
          uiImportAliases.add(mapping.wildcard ? `${basePrefix}/components` : basePrefix);
          break;
        }
        if (isExistingDir(directDir)) {
          detectedUiDir = toPosix(path.relative(rootDir, directDir));
          uiImportAliases.add(basePrefix);
          break;
        }
      }
      if (detectedUiDir) {
        break;
      }
    }
  }

  // 4. Workspace package fallback (for monorepos using package.json exports without tsconfig paths)
  if (!detectedUiDir || !detectedCss) {
    const wsUi = discoverWorkspaceUiPackage(rootDir, workspaceRoot);
    if (wsUi) {
      detectedSources.push(`workspace:${wsUi.packageName}`);
      if (!detectedUiDir && wsUi.uiDirRel) {
        detectedUiDir = wsUi.uiDirRel;
        if (wsUi.importAlias) {
          uiImportAliases.add(wsUi.importAlias);
        }
      }
      if (!detectedCss && wsUi.cssRel) {
        detectedCss = wsUi.cssRel;
      }
    }
  }

  let detectedDoc = DESIGN_DOC_CANDIDATES.find((c) => existsSync(path.resolve(rootDir, c)));
  if (!detectedDoc && resolveRealPath(workspaceRoot) !== resolveRealPath(rootDir)) {
    const rootDoc = DESIGN_DOC_CANDIDATES.find((c) => existsSync(path.resolve(workspaceRoot, c)));
    if (rootDoc) {
      detectedDoc = toPosix(path.relative(rootDir, path.resolve(workspaceRoot, rootDoc)));
    }
  }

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
    workspaceRoot,
    cssDeclared,
  };
}
