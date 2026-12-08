import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { type CanonManifest, CanonManifestSchema, KANON_PATHS, KanonError } from "@kanon-ui/core";
import { getBuiltinCanon } from "./canons/index.js";
import { assertWithinWorkspace, atomicWriteFile } from "./workspace-guard.js";

export function loadLockedCanonFromRepo(
  cwd: string,
  workspaceRoot: string,
): CanonManifest | undefined {
  const canonPath = path.resolve(cwd, KANON_PATHS.canon);
  if (!existsSync(canonPath)) {
    return undefined;
  }
  assertWithinWorkspace(workspaceRoot, canonPath, KANON_PATHS.canon);
  try {
    const raw = JSON.parse(readFileSync(canonPath, "utf8")) as unknown;
    return CanonManifestSchema.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new KanonError("KANON_INVALID_CANON", `Invalid ${KANON_PATHS.canon}: ${msg}`, {
      cause: err,
    });
  }
}

export function saveLockedCanonToRepo(
  cwd: string,
  workspaceRoot: string,
  canon: CanonManifest,
): string {
  const canonPath = path.resolve(cwd, KANON_PATHS.canon);
  atomicWriteFile(
    workspaceRoot,
    canonPath,
    `${JSON.stringify(canon, null, 2)}\n`,
    KANON_PATHS.canon,
  );
  return canonPath;
}

export interface ResolveCanonOptions {
  idOrPath: string;
  cwd: string;
  workspaceRoot: string;
  persistLock?: boolean | undefined;
}

/**
 * Resolves a Design Canon strictly offline in deterministic order:
 * 1. Built-in MIT flagship Canons (`linear-precision`, `macos-vibrancy`, `ios-tactile`, `swiss-editorial`)
 * 2. Already-locked `.kanon/canon.json` matching the requested ID
 * 3. Local JSON manifest path inside the workspace boundary
 */
export function resolveCanon(options: ResolveCanonOptions): CanonManifest {
  const ref = options.idOrPath.trim();

  // 1. Built-in MIT flagship Canons (0ms, zero network)
  const builtin = getBuiltinCanon(ref);
  if (builtin) {
    if (options.persistLock) {
      saveLockedCanonToRepo(options.cwd, options.workspaceRoot, builtin);
    }
    return builtin;
  }

  // 2. Offline locked `.kanon/canon.json` match
  const locked = loadLockedCanonFromRepo(options.cwd, options.workspaceRoot);
  if (locked && locked.id === ref) {
    return locked;
  }

  // 3. Local JSON manifest inside workspace boundary
  if (ref.endsWith(".json") || ref.startsWith("./") || ref.startsWith("../")) {
    const absLocal = path.resolve(options.cwd, ref);
    assertWithinWorkspace(options.workspaceRoot, absLocal, "Canon manifest");
    if (!existsSync(absLocal)) {
      throw new KanonError("KANON_INVALID_CANON", `Canon file not found at "${absLocal}".`);
    }
    let parsed: CanonManifest;
    try {
      const raw = JSON.parse(readFileSync(absLocal, "utf8")) as unknown;
      parsed = CanonManifestSchema.parse(raw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new KanonError("KANON_INVALID_CANON", `Invalid Canon manifest "${ref}": ${msg}`, {
        cause: err,
      });
    }
    if (options.persistLock) {
      saveLockedCanonToRepo(options.cwd, options.workspaceRoot, parsed);
    }
    return parsed;
  }

  throw new KanonError(
    "KANON_INVALID_CANON",
    `Unknown Canon "${ref}". Built-in MIT Canons: linear-precision, macos-vibrancy, ios-tactile, swiss-editorial.`,
    {
      hint: "Pass a built-in Canon name or a local ./canon.json manifest path inside the workspace.",
    },
  );
}
