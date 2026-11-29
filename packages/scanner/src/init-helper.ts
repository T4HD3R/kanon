import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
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
      if (
        rawCfg.includes("@shadcn/lint") ||
        rawCfg.includes("eslint-plugin-shadcn") ||
        rawCfg.includes("shadcn-lint")
      ) {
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

/**
 * Resolves a path by canonicalizing its deepest existing ancestor via `realpathSync.native`
 * so symlink escapes cannot bypass boundary containment.
 */
function resolveRealPath(targetPath: string): string {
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

function assertWithinBoundary(boundaryRoot: string, targetAbsPath: string): void {
  const realRoot = resolveRealPath(boundaryRoot);
  const realTarget = resolveRealPath(targetAbsPath);
  const rel = path.relative(realRoot, realTarget);
  if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(
      `Refusing to write AGENTS.md outside repository boundary: "${targetAbsPath}" is outside "${realRoot}".`,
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
