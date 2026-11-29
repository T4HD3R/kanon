import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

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
 * Inspects a target repository for sibling design-system and lint tooling
 * (`components.json`, `oxlint`, `@shadcn/lint`, Tailwind v4, `AGENTS.md`).
 */
export function detectProjectTooling(rootDir: string): ProjectToolingInfo {
  const absRoot = path.resolve(rootDir);
  const deps = readPackageDeps(path.join(absRoot, "package.json"));

  const oxlintConfigCandidates = [".oxlintrc.json", "oxlint.json", ".oxlintrc.jsonc"];
  const oxlintConfigPath = oxlintConfigCandidates
    .map((name) => path.join(absRoot, name))
    .find(isExistingFile);

  const hasOxlint = Boolean(deps["oxlint"] || oxlintConfigPath);

  let hasShadcnLint = Boolean(
    deps["@shadcn/lint"] || deps["eslint-plugin-shadcn"] || deps["shadcn-lint"],
  );
  if (!hasShadcnLint && oxlintConfigPath) {
    try {
      const rawCfg = readFileSync(oxlintConfigPath, "utf8");
      if (rawCfg.includes("@shadcn/lint") || rawCfg.includes("shadcn")) {
        hasShadcnLint = true;
      }
    } catch {
      // Ignore unreadable config; detection stays conservative
    }
  }

  const twVersion = deps["tailwindcss"] ?? "";
  const hasTailwindV4 = Boolean(
    deps["@tailwindcss/vite"] || deps["@tailwindcss/postcss"] || /(?:^|[^\d])4\./.test(twVersion),
  );

  return {
    hasComponentsJson: isExistingFile(path.join(absRoot, "components.json")),
    hasOxlint,
    hasShadcnLint,
    hasTailwindV4,
    hasAgentsMd: isExistingFile(path.join(absRoot, "AGENTS.md")),
  };
}

function assertWithinBoundary(boundaryRoot: string, targetAbsPath: string): void {
  const normRoot = path.resolve(boundaryRoot);
  const normTarget = path.resolve(targetAbsPath);
  const rel = path.relative(normRoot, normTarget);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `Refusing to write AGENTS.md outside repository boundary: "${targetAbsPath}" is outside "${normRoot}".`,
    );
  }
}

export function renderAgentsGuardrailBlock(): string {
  return [
    KANON_AGENTS_START,
    "## Design System Guardrails (Kanon)",
    "1. Run `npx kanon scan --write` and read `.kanon/.cache/context.md` before editing UI.",
    "2. Use `npx kanon inspect <primitive-or-token>` to check exact imports, variants, and token values.",
    "3. Reuse installed primitives and semantic CSS tokens; never invent undefined `--token` names.",
    "4. Run `npx kanon check --changed --json` before finishing and follow structured `fix` hints (or `npx kanon sync` for `kanon/token-drift`).",
    KANON_AGENTS_END,
  ].join("\n");
}

/**
 * Idempotently injects or updates Kanon's short managed protocol block in `AGENTS.md`.
 */
export function syncAgentsDoc(
  agentsAbsPath: string,
  options?: { boundaryRoot?: string },
): AgentsSyncResult {
  if (options?.boundaryRoot) {
    assertWithinBoundary(options.boundaryRoot, agentsAbsPath);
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

  const startMatch = /^[ \t]*<!--\s*kanon:agents:start\s*-->[ \t]*$/m.exec(content);
  if (startMatch && startMatch.index !== undefined) {
    const afterStart = startMatch.index + startMatch[0].length;
    const rest = content.slice(afterStart);
    const endMatch = /^[ \t]*<!--\s*kanon:agents:end\s*-->[ \t]*$/m.exec(rest);
    if (endMatch && endMatch.index !== undefined) {
      const endOffset = afterStart + endMatch.index + endMatch[0].length;
      const nextContent =
        content.slice(0, startMatch.index) + blockWithEol + content.slice(endOffset);
      if (nextContent === content) {
        return { mode: "unchanged", updated: false, filePath: agentsAbsPath };
      }
      writeFileSync(agentsAbsPath, nextContent, "utf8");
      return { mode: "updated", updated: true, filePath: agentsAbsPath };
    }
  }

  const trimmed = content.trimEnd();
  const nextContent =
    trimmed.length > 0 ? `${trimmed}${eol}${eol}${blockWithEol}${eol}` : `${blockWithEol}${eol}`;
  writeFileSync(agentsAbsPath, nextContent, "utf8");
  return { mode: "appended", updated: true, filePath: agentsAbsPath };
}
