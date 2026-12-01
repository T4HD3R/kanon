import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import type { Diagnostic, Inventory } from "@kanon-ui/core";
import { KanonError } from "@kanon-ui/core";

export interface ChangedFilesResult {
  gitRoot: string;
  baseRef?: string;
  /** Changed paths normalized relative to `rootDir` using POSIX slashes. */
  files: string[];
}

function toPosix(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

function pathKey(p: string): string {
  const norm = toPosix(p);
  return process.platform === "win32" ? norm.toLowerCase() : norm;
}

function canonicalizePath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function runGit(args: string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function parseNullDelimited(output: string): string[] {
  return output
    .split("\0")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Resolves Git-changed files relative to `rootDir` (including untracked files).
 * - Without `baseRef`: staged, unstaged, and untracked working-tree changes relative to `HEAD`.
 * - With `baseRef`: changes since `merge-base(baseRef, HEAD)` plus working-tree/untracked edits.
 *
 * Throws an actionable error when `rootDir` is not inside a Git repository or `baseRef` is invalid.
 */
export function getChangedFiles(rootDir: string, baseRef?: string): ChangedFilesResult {
  const absRoot = canonicalizePath(rootDir);

  if (baseRef !== undefined) {
    const trimmed = baseRef.trim();
    if (trimmed.length === 0 || trimmed.startsWith("-")) {
      throw new KanonError(
        "KANON_GIT_BAD_REF",
        `Invalid git base ref "${baseRef}": ref must be a non-empty revision name not starting with "-".`,
        { hint: "Pass a valid branch, tag, or commit SHA (e.g. --changed origin/main)." },
      );
    }
  }

  let gitRoot: string;
  try {
    gitRoot = canonicalizePath(runGit(["rev-parse", "--show-toplevel"], absRoot).trim());
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new KanonError(
      "KANON_GIT_NOT_REPO",
      `--changed requires a Git repository at "${absRoot}".`,
      {
        hint: "Initialize Git or run without --changed.",
        cause: err instanceof Error ? err : new Error(msg),
      },
    );
  }

  const rawGitPaths = new Set<string>();

  if (baseRef) {
    const ref = baseRef.trim();
    // Validate revision first so bad refs fail loudly instead of returning empty sets
    try {
      runGit(["rev-parse", "--verify", `${ref}^{commit}`], gitRoot);
    } catch (err) {
      throw new KanonError("KANON_GIT_BAD_REF", `Unknown git base ref "${ref}".`, {
        hint: "Verify the ref exists locally (e.g. git fetch origin) or omit the ref to diff against HEAD.",
        cause: err,
      });
    }

    let diffTarget = ref;
    try {
      const mergeBase = runGit(["merge-base", ref, "HEAD"], gitRoot).trim();
      if (mergeBase) {
        diffTarget = mergeBase;
      }
    } catch {
      // Shallow clone or unborn HEAD: fall back directly to comparing against ref
    }

    const diffOut = runGit(
      ["diff", "--name-only", "-z", "--diff-filter=ACMRTUXB", diffTarget, "--"],
      gitRoot,
    );
    for (const p of parseNullDelimited(diffOut)) {
      rawGitPaths.add(p);
    }
  } else {
    let hasHead = true;
    try {
      runGit(["rev-parse", "--verify", "HEAD"], gitRoot);
    } catch {
      hasHead = false;
    }

    if (hasHead) {
      const diffOut = runGit(
        ["diff", "--name-only", "-z", "--diff-filter=ACMRTUXB", "HEAD", "--"],
        gitRoot,
      );
      for (const p of parseNullDelimited(diffOut)) {
        rawGitPaths.add(p);
      }
    } else {
      const stagedOut = runGit(
        ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMRTUXB", "--"],
        gitRoot,
      );
      const unstagedOut = runGit(
        ["diff", "--name-only", "-z", "--diff-filter=ACMRTUXB", "--"],
        gitRoot,
      );
      for (const p of [...parseNullDelimited(stagedOut), ...parseNullDelimited(unstagedOut)]) {
        rawGitPaths.add(p);
      }
    }
  }

  // Always include untracked files so newly created UI files are gated before git add
  const untrackedOut = runGit(["ls-files", "--others", "--exclude-standard", "-z"], gitRoot);
  for (const p of parseNullDelimited(untrackedOut)) {
    rawGitPaths.add(p);
  }

  const mapped: string[] = [];
  const seen = new Set<string>();
  for (const gitRel of rawGitPaths) {
    const absFile = path.resolve(gitRoot, gitRel);
    const relFromRoot = toPosix(path.relative(absRoot, absFile));
    const key = pathKey(relFromRoot);
    if (!seen.has(key)) {
      seen.add(key);
      mapped.push(relFromRoot);
    }
  }

  mapped.sort((a, b) => a.localeCompare(b));

  return {
    gitRoot,
    ...(baseRef ? { baseRef: baseRef.trim() } : {}),
    files: mapped,
  };
}

/**
 * Filters full-repository diagnostics down to findings attributable to `changedFiles`.
 * Preserves cross-file token regressions whenever any scanned CSS file or design doc changed.
 */
export function filterDiagnosticsByChangedFiles(
  diagnostics: readonly Diagnostic[],
  inventory: Inventory,
  changedFiles: readonly string[],
): Diagnostic[] {
  if (changedFiles.length === 0) {
    return [];
  }

  const changedKeys = new Set(changedFiles.map(pathKey));
  const cssFiles = inventory.cssFiles ?? (inventory.cssEntry ? [inventory.cssEntry] : []);
  const cssChanged = cssFiles.some((f) => changedKeys.has(pathKey(f)));
  const docChanged = inventory.designDoc ? changedKeys.has(pathKey(inventory.designDoc)) : false;

  return diagnostics.filter((diag) => {
    if (changedKeys.has(pathKey(diag.file))) {
      return true;
    }

    if (diag.locations?.some((loc) => changedKeys.has(pathKey(loc.file)))) {
      return true;
    }

    // Editing CSS tokens can drift DESIGN.md or break references/utilities in untouched TSX files
    if (
      cssChanged &&
      (diag.ruleId === "kanon/token-drift" ||
        diag.ruleId === "kanon/undefined-token" ||
        diag.ruleId === "kanon/undefined-utility")
    ) {
      return true;
    }

    if (docChanged && diag.ruleId === "kanon/token-drift") {
      return true;
    }

    return false;
  });
}
