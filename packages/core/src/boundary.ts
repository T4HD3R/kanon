import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { KanonError } from "./errors.js";

const MAX_SYMLINK_DEPTH = 40;

/**
 * Resolves a filesystem path to its canonical real path even when leaf segments do not exist yet,
 * following dangling symlinks safely so a symlink targeting outside the workspace cannot bypass
 * boundary enforcement.
 */
export function resolveCanonicalPath(targetPath: string, depth = 0): string {
  if (depth > MAX_SYMLINK_DEPTH) {
    throw new KanonError(
      "KANON_PATH_OUTSIDE_WORKSPACE",
      `Too many nested symlinks while resolving "${targetPath}".`,
    );
  }

  const abs = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let cursor = abs;

  while (true) {
    let stat: ReturnType<typeof lstatSync> | undefined;
    try {
      stat = lstatSync(cursor);
    } catch {
      stat = undefined;
    }

    if (stat) {
      if (stat.isSymbolicLink()) {
        // Resolve even dangling symlinks before falling back to walking parents
        const linkTarget = readlinkSync(cursor);
        const nextPath = path.resolve(path.dirname(cursor), linkTarget);
        const resolvedLink = resolveCanonicalPath(nextPath, depth + 1);
        return missingSegments.length > 0
          ? path.join(resolvedLink, ...missingSegments)
          : resolvedLink;
      }

      let realAncestor: string;
      try {
        realAncestor = realpathSync.native(cursor);
      } catch (err) {
        throw new KanonError(
          "KANON_PATH_OUTSIDE_WORKSPACE",
          `Unable to resolve canonical path for "${cursor}".`,
          { cause: err },
        );
      }
      return missingSegments.length > 0
        ? path.join(realAncestor, ...missingSegments)
        : realAncestor;
    }

    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return missingSegments.length > 0 ? path.join(cursor, ...missingSegments) : cursor;
    }
    missingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }
}

export interface WorkspaceBoundaryOptions {
  /** Allow the target path to equal `workspaceRoot` itself (for directory checks). */
  allowRoot?: boolean | undefined;
}

export function isWithinWorkspace(
  workspaceRoot: string,
  targetAbsPath: string,
  options?: WorkspaceBoundaryOptions,
): boolean {
  try {
    const realRoot = resolveCanonicalPath(workspaceRoot);
    const realTarget = resolveCanonicalPath(targetAbsPath);
    const rel = path.relative(realRoot, realTarget);
    if (rel === "") {
      return options?.allowRoot === true;
    }
    return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

export function assertWithinWorkspace(
  workspaceRoot: string,
  targetAbsPath: string,
  label = "file",
  options?: WorkspaceBoundaryOptions,
): void {
  const realRoot = resolveCanonicalPath(workspaceRoot);
  const realTarget = resolveCanonicalPath(targetAbsPath);
  const rel = path.relative(realRoot, realTarget);
  const escapes =
    (rel === "" && options?.allowRoot !== true) ||
    rel === ".." ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel);
  if (escapes) {
    throw new KanonError(
      "KANON_PATH_OUTSIDE_WORKSPACE",
      `Refusing to access ${label} outside workspace boundary: "${targetAbsPath}" escapes "${realRoot}".`,
    );
  }
}

/**
 * Atomically writes UTF-8 text to a file inside `workspaceRoot` using an exclusive temp file
 * (`flag: "wx"`) + `renameSync` so concurrent hooks or MCP calls never collide or leave half-written JSON.
 */
export function atomicWriteFile(
  workspaceRoot: string,
  targetAbsPath: string,
  content: string,
  label = "file",
): void {
  assertWithinWorkspace(workspaceRoot, targetAbsPath, label, { allowRoot: false });
  const dir = path.dirname(targetAbsPath);
  assertWithinWorkspace(workspaceRoot, dir, `${label} directory`, { allowRoot: true });
  mkdirSync(dir, { recursive: true });
  const uniqueSuffix = randomBytes(6).toString("hex");
  const tmpPath = `${targetAbsPath}.kanon-${process.pid}-${uniqueSuffix}.tmp`;
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8", flag: "wx" });
    renameSync(tmpPath, targetAbsPath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) {
        unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort temp cleanup
    }
    throw err;
  }
}
