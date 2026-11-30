import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assertWithinBoundary, findWorkspaceRoot } from "./config-discovery.js";

export const KANON_AGENTS_START = "<!-- kanon:agents:start -->";
export const KANON_AGENTS_END = "<!-- kanon:agents:end -->";

export interface ProjectToolingInfo {
  hasComponentsJson: boolean;
  hasOxlint: boolean;
  hasShadcnLint: boolean;
  hasTailwindV4: boolean;
  hasAgentsMd: boolean;
}

export interface AgentsSyncResult {
  mode: "created" | "appended" | "updated" | "unchanged";
  updated: boolean;
  filePath: string;
}

function isExistingFile(absPath: string): boolean {
  try {
    return statSync(absPath).isFile();
  } catch {
    return false;
  }
}

function readPackageDeps(pkgPath: string): Record<string, string> {
  if (!isExistingFile(pkgPath)) {
    return {};
  }
  try {
    const raw = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return {
      ...raw.dependencies,
      ...raw.devDependencies,
    };
  } catch {
    return {};
  }
}

/**
 * Parses `catalog:` and named `catalogs:` maps from `pnpm-workspace.yaml` so dependencies
 * declared with `"catalog:"` or `"catalog:<name>"` resolve to their real semver specs.
 */
function parsePnpmWorkspaceCatalogs(workspaceYamlPath: string): {
  defaultCatalog: Record<string, string>;
  namedCatalogs: Record<string, Record<string, string>>;
} {
  const defaultCatalog: Record<string, string> = {};
  const namedCatalogs: Record<string, Record<string, string>> = {};
  if (!isExistingFile(workspaceYamlPath)) {
    return { defaultCatalog, namedCatalogs };
  }

  let content: string;
  try {
    content = readFileSync(workspaceYamlPath, "utf8");
  } catch {
    return { defaultCatalog, namedCatalogs };
  }

  const lines = content.split(/\r?\n/);
  let section: "none" | "catalog" | "catalogs" = "none";
  let currentNamed: string | undefined;
  let namedCatalogIndent: number | undefined;

  for (const rawLine of lines) {
    if (rawLine.trimStart().startsWith("#")) {
      continue;
    }
    const commentStripped = rawLine.replace(/\s+#.*$/, "");
    if (commentStripped.trim().length === 0) {
      continue;
    }

    const indent = commentStripped.length - commentStripped.trimStart().length;
    const trimmed = commentStripped.trim();

    if (indent === 0) {
      if (trimmed === "catalog:") {
        section = "catalog";
        currentNamed = undefined;
        namedCatalogIndent = undefined;
      } else if (trimmed === "catalogs:") {
        section = "catalogs";
        currentNamed = undefined;
        namedCatalogIndent = undefined;
      } else {
        section = "none";
        currentNamed = undefined;
        namedCatalogIndent = undefined;
      }
      continue;
    }

    if (section === "catalog") {
      const kv = /^["']?([^"':]+)["']?\s*:\s*["']?([^"']+)["']?$/.exec(trimmed);
      if (kv?.[1] && kv[2]) {
        defaultCatalog[kv[1].trim()] = kv[2].trim();
      }
      continue;
    }

    if (section === "catalogs") {
      if (
        trimmed.endsWith(":") &&
        (namedCatalogIndent === undefined || indent <= namedCatalogIndent)
      ) {
        namedCatalogIndent = indent;
        currentNamed = trimmed
          .slice(0, -1)
          .replace(/^["']|["']$/g, "")
          .trim();
        namedCatalogs[currentNamed] ??= {};
        continue;
      }
      if (currentNamed && namedCatalogIndent !== undefined && indent > namedCatalogIndent) {
        const kv = /^["']?([^"':]+)["']?\s*:\s*["']?([^"']+)["']?$/.exec(trimmed);
        if (kv?.[1] && kv[2]) {
          const target = namedCatalogs[currentNamed] ?? {};
          target[kv[1].trim()] = kv[2].trim();
          namedCatalogs[currentNamed] = target;
        }
      }
    }
  }

  return { defaultCatalog, namedCatalogs };
}

function resolveCatalogVersion(
  pkgName: string,
  spec: string | undefined,
  catalogs: {
    defaultCatalog: Record<string, string>;
    namedCatalogs: Record<string, Record<string, string>>;
  },
): string {
  if (!spec) {
    return "";
  }
  const trimmed = spec.trim();
  if (!trimmed.startsWith("catalog:")) {
    return trimmed;
  }
  const catalogName = trimmed.slice("catalog:".length).trim();
  if (!catalogName || catalogName === "default") {
    return catalogs.defaultCatalog[pkgName] ?? "";
  }
  return catalogs.namedCatalogs[catalogName]?.[pkgName] ?? "";
}

/**
 * Inspects a target repository (including enclosing monorepo root and pnpm catalogs) for sibling
 * design-system and lint tooling (`components.json`, `oxlint`, `@shadcn/lint`, Tailwind v4, `AGENTS.md`).
 */
export function detectProjectTooling(rootDir: string, cssAbsPath?: string): ProjectToolingInfo {
  const absRoot = path.resolve(rootDir);
  const workspaceRoot = findWorkspaceRoot(absRoot);
  const catalogs = parsePnpmWorkspaceCatalogs(path.join(workspaceRoot, "pnpm-workspace.yaml"));

  const workspaceDeps =
    workspaceRoot !== absRoot ? readPackageDeps(path.join(workspaceRoot, "package.json")) : {};
  const localDeps = readPackageDeps(path.join(absRoot, "package.json"));
  const deps: Record<string, string> = { ...workspaceDeps, ...localDeps };

  const oxlintConfigCandidates = [".oxlintrc.json", "oxlint.json", ".oxlintrc.jsonc"];
  const oxlintSearchDirs = workspaceRoot !== absRoot ? [absRoot, workspaceRoot] : [absRoot];
  const oxlintConfigPaths = oxlintSearchDirs.flatMap((dir) =>
    oxlintConfigCandidates.map((name) => path.join(dir, name)).filter(isExistingFile),
  );

  const hasOxlint = Boolean(deps["oxlint"] || oxlintConfigPaths.length > 0);

  let hasShadcnLint = Boolean(
    deps["@shadcn/lint"] || deps["eslint-plugin-shadcn"] || deps["shadcn-lint"],
  );
  if (!hasShadcnLint) {
    for (const oxlintConfigPath of oxlintConfigPaths) {
      try {
        const rawCfg = readFileSync(oxlintConfigPath, "utf8");
        if (
          rawCfg.includes("@shadcn/lint") ||
          rawCfg.includes("eslint-plugin-shadcn") ||
          rawCfg.includes("shadcn-lint")
        ) {
          hasShadcnLint = true;
          break;
        }
      } catch {
        // Ignore unreadable config; detection stays conservative
      }
    }
  }

  const twVersion = resolveCatalogVersion("tailwindcss", deps["tailwindcss"], catalogs);
  let hasTailwindV4 = Boolean(
    deps["@tailwindcss/vite"] || deps["@tailwindcss/postcss"] || /(?:^|[^\d])4\./.test(twVersion),
  );
  if (!hasTailwindV4 && cssAbsPath && isExistingFile(cssAbsPath)) {
    try {
      const cssHead = readFileSync(cssAbsPath, "utf8");
      if (
        /@import\s+["']tailwindcss["']|@theme(?:\s+(?:inline|static|default|reference))*\s*\{/.test(
          cssHead,
        )
      ) {
        hasTailwindV4 = true;
      }
    } catch {
      // Ignore unreadable CSS file
    }
  }

  return {
    hasComponentsJson: isExistingFile(path.join(absRoot, "components.json")),
    hasOxlint,
    hasShadcnLint,
    hasTailwindV4,
    hasAgentsMd:
      isExistingFile(path.join(absRoot, "AGENTS.md")) ||
      (workspaceRoot !== absRoot && isExistingFile(path.join(workspaceRoot, "AGENTS.md"))),
  };
}

export function renderAgentsGuardrailBlock(): string {
  return [
    KANON_AGENTS_START,
    "## Design System Guardrails (Kanon)",
    "1. Run `npx kanon-ui scan --write` and read `.kanon/.cache/context.md` before editing UI.",
    "2. Use `npx kanon-ui inspect <primitive-or-token>` to check exact imports, variants, and token values.",
    "3. Reuse installed primitives and semantic CSS tokens; never invent undefined `--token` names.",
    "4. Run `npx kanon-ui check --changed --json` before finishing and follow structured `fix` hints (or `npx kanon-ui sync` for `kanon/token-drift`).",
    KANON_AGENTS_END,
  ].join("\n");
}

interface ManagedMarkerSpan {
  startOffset: number;
  endOffset: number;
}

/**
 * Finds the single valid top-level `<!-- kanon:agents:start/end -->` pair outside Markdown
 * fenced code blocks. Throws on malformed/unclosed/duplicate markers to prevent data loss.
 */
function findManagedAgentsMarkerSpan(
  content: string,
  filePath: string,
): ManagedMarkerSpan | undefined {
  const lineRegex = /[^\r\n]*(?:\r?\n|$)/g;
  let activeFence: { char: "`" | "~"; len: number } | undefined;
  const starts: Array<{ startOffset: number; line: number }> = [];
  const ends: Array<{ endOffset: number; line: number }> = [];

  let lineNumber = 0;
  let match: RegExpExecArray | null;
  while ((match = lineRegex.exec(content)) !== null) {
    const rawLine = match[0];
    if (rawLine.length === 0) {
      break;
    }
    lineNumber += 1;
    const lineText = rawLine.replace(/\r?\n$/, "");
    const trimmed = lineText.trim();

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "";
      const char = marker[0] as "`" | "~";
      if (!activeFence) {
        activeFence = { char, len: marker.length };
      } else if (
        activeFence.char === char &&
        marker.length >= activeFence.len &&
        trimmed.slice(marker.length).trim() === ""
      ) {
        activeFence = undefined;
      }
      continue;
    }

    if (activeFence) {
      continue;
    }

    if (/^<!--\s*kanon:agents:start\s*-->$/.test(trimmed)) {
      starts.push({ startOffset: match.index, line: lineNumber });
    } else if (/^<!--\s*kanon:agents:end\s*-->$/.test(trimmed)) {
      ends.push({ endOffset: match.index + lineText.length, line: lineNumber });
    }
  }

  if (starts.length === 0 && ends.length === 0) {
    return undefined;
  }

  if (starts.length !== 1 || ends.length !== 1) {
    throw new Error(
      `Malformed Kanon markers in "${filePath}": found ${starts.length} start marker(s) and ${ends.length} end marker(s) outside code fences. Fix the markers manually before running kanon init --agents.`,
    );
  }

  const start = starts[0];
  const end = ends[0];
  if (!start || !end || end.line <= start.line) {
    throw new Error(
      `Malformed Kanon markers in "${filePath}": end marker appears before or on the same line as start marker.`,
    );
  }

  return { startOffset: start.startOffset, endOffset: end.endOffset };
}

/**
 * Idempotently injects or updates Kanon's short managed protocol block in `AGENTS.md`.
 */
export function syncAgentsDoc(
  agentsAbsPath: string,
  options?: { boundaryRoot?: string },
): AgentsSyncResult {
  if (options?.boundaryRoot) {
    assertWithinBoundary(options.boundaryRoot, agentsAbsPath, "AGENTS.md");
  }

  const block = renderAgentsGuardrailBlock();

  if (!existsSync(agentsAbsPath)) {
    const created = `# AGENTS.md\n\n${block}\n`;
    mkdirSync(path.dirname(agentsAbsPath), { recursive: true });
    writeFileSync(agentsAbsPath, created, "utf8");
    return { mode: "created", updated: true, filePath: agentsAbsPath };
  }

  const content = readFileSync(agentsAbsPath, "utf8");
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const blockWithEol = block.replace(/\n/g, eol);

  const span = findManagedAgentsMarkerSpan(content, agentsAbsPath);
  if (span) {
    const nextContent =
      content.slice(0, span.startOffset) + blockWithEol + content.slice(span.endOffset);
    if (nextContent === content) {
      return { mode: "unchanged", updated: false, filePath: agentsAbsPath };
    }
    writeFileSync(agentsAbsPath, nextContent, "utf8");
    return { mode: "updated", updated: true, filePath: agentsAbsPath };
  }

  const trimmed = content.trimEnd();
  const nextContent =
    trimmed.length > 0 ? `${trimmed}${eol}${eol}${blockWithEol}${eol}` : `${blockWithEol}${eol}`;
  writeFileSync(agentsAbsPath, nextContent, "utf8");
  return { mode: "appended", updated: true, filePath: agentsAbsPath };
}
