import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  atomicWriteFile,
  KANON_PATHS,
  type KanonConfig,
  ScannedFileRecordSchema,
} from "@kanon-ui/core";
import type { FileScanContribution } from "./code-scanner.js";
import { findWorkspaceRoot, isWithinDirectory } from "./config-discovery.js";
import { type ScanRepositoryOptions, type ScanResult, scanRepository } from "./index.js";

const CACHE_FILE_NAME = "file-scan-cache-v3.json";
const CACHE_SCHEMA_VERSION = 3 as const;

/**
 * Only trust the `(mtimeMs, size)` fast path when a file has not been modified within the last second,
 * eliminating same-millisecond / coarse-filesystem stale hits right after an agent edit in `kanon hook`.
 */
const SAFE_MTIME_AGE_MS = 1000;

export interface CachedFileEntry {
  mtimeMs: number;
  size: number;
  sha256: string;
  contribution: FileScanContribution;
}

interface DiskFileScanCache {
  version: typeof CACHE_SCHEMA_VERSION;
  configHash: string;
  primitivesSignature: string;
  entries: Record<string, CachedFileEntry>;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

function parseDiskFileScanCache(raw: unknown): DiskFileScanCache | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  if (
    obj["version"] !== CACHE_SCHEMA_VERSION ||
    typeof obj["configHash"] !== "string" ||
    obj["configHash"].length === 0 ||
    typeof obj["primitivesSignature"] !== "string" ||
    !obj["entries"] ||
    typeof obj["entries"] !== "object" ||
    Array.isArray(obj["entries"])
  ) {
    return undefined;
  }

  const entries: Record<string, CachedFileEntry> = {};
  for (const [key, val] of Object.entries(obj["entries"] as Record<string, unknown>)) {
    if (!val || typeof val !== "object" || Array.isArray(val)) {
      return undefined;
    }
    const entry = val as Record<string, unknown>;
    if (
      typeof entry["mtimeMs"] !== "number" ||
      !Number.isFinite(entry["mtimeMs"]) ||
      entry["mtimeMs"] < 0 ||
      typeof entry["size"] !== "number" ||
      !Number.isInteger(entry["size"]) ||
      entry["size"] < 0 ||
      typeof entry["sha256"] !== "string" ||
      !SHA256_HEX_RE.test(entry["sha256"]) ||
      !entry["contribution"] ||
      typeof entry["contribution"] !== "object" ||
      Array.isArray(entry["contribution"])
    ) {
      return undefined;
    }
    const contrib = entry["contribution"] as Record<string, unknown>;
    if (!ScannedFileRecordSchema.safeParse(contrib["record"]).success) {
      return undefined;
    }
    entries[key] = {
      mtimeMs: entry["mtimeMs"],
      size: entry["size"],
      sha256: entry["sha256"],
      contribution: contrib as unknown as FileScanContribution,
    };
  }

  return {
    version: CACHE_SCHEMA_VERSION,
    configHash: obj["configHash"],
    primitivesSignature: obj["primitivesSignature"],
    entries,
  };
}

export interface IncrementalScanOptions extends ScanRepositoryOptions {
  /** Persist updated delta cache under `.kanon/.cache/` when `.kanon/` exists (default: true). */
  writeCache?: boolean | undefined;
}

export interface IncrementalScanResult extends ScanResult {
  cacheHits: number;
  cacheMisses: number;
}

function computeConfigHash(config: KanonConfig): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        cacheVersion: CACHE_SCHEMA_VERSION,
        root: config.root,
        uiDir: config.uiDir,
        shellDir: config.shellDir,
        compositeDirs: config.compositeDirs,
        routeDirs: config.routeDirs,
        uiImportAliases: config.uiImportAliases,
        cssEntry: config.cssEntry,
        cssEntries: config.cssEntries,
        include: config.include,
        exclude: config.exclude,
        canon: config.canon,
        surface: config.surface,
        godViewMaxLines: config.rules.godViewMaxLines,
        maxUseStatePerComponent: config.rules.maxUseStatePerComponent,
      }),
    )
    .digest("hex")
    .slice(0, 24);
}

function loadDiskCache(
  cacheAbsPath: string,
  expectedConfigHash: string,
): DiskFileScanCache | undefined {
  if (!existsSync(cacheAbsPath)) {
    return undefined;
  }
  try {
    const raw = JSON.parse(readFileSync(cacheAbsPath, "utf8")) as unknown;
    const parsed = parseDiskFileScanCache(raw);
    if (!parsed || parsed.configHash !== expectedConfigHash) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * High-speed `<80ms` incremental repository scanner used by `kanon hook` and MCP `kanon_check`.
 * Reuses AST `FileScanContribution` records for unchanged application source files via
 * age-guarded `(mtimeMs, size)` fast-path + UTF-8 `sha256` content verification, validates the
 * cache payload with Zod on load, and commits atomically on write.
 */
export async function scanRepositoryIncremental(
  cwd: string,
  config: KanonConfig,
  options?: IncrementalScanOptions,
): Promise<IncrementalScanResult> {
  const absCwd = path.resolve(cwd);
  const workspaceRoot = findWorkspaceRoot(absCwd);
  const kanonDirAbs = path.resolve(absCwd, ".kanon");
  const cacheDirAbs = path.resolve(absCwd, KANON_PATHS.cacheDir);
  const cacheAbsPath = path.join(cacheDirAbs, CACHE_FILE_NAME);
  const configHash = computeConfigHash(config);
  const previousCache = loadDiskCache(cacheAbsPath, configHash);

  let cacheHits = 0;
  let cacheMisses = 0;
  const nextEntries: Record<string, CachedFileEntry> = {};
  let nextPrimitivesSig: string | undefined;

  const result = await scanRepository(absCwd, config, {
    ...options,
    resolveCachedFile(relPath, absPath, primitivesSignature) {
      nextPrimitivesSig = primitivesSignature;
      if (!previousCache || previousCache.primitivesSignature !== primitivesSignature) {
        cacheMisses += 1;
        return undefined;
      }
      const prev = previousCache.entries[relPath];
      if (!prev) {
        cacheMisses += 1;
        return undefined;
      }
      try {
        const st = statSync(absPath);
        const now = Date.now();
        if (
          st.size === prev.size &&
          Math.abs(st.mtimeMs - prev.mtimeMs) < 1 &&
          now - st.mtimeMs > SAFE_MTIME_AGE_MS
        ) {
          cacheHits += 1;
          nextEntries[relPath] = prev;
          return { hit: prev.contribution };
        }
        const source = readFileSync(absPath, "utf8");
        const sha256 = createHash("sha256").update(source, "utf8").digest("hex");
        if (sha256 === prev.sha256) {
          const updated: CachedFileEntry = {
            mtimeMs: st.mtimeMs,
            size: st.size,
            sha256,
            contribution: prev.contribution,
          };
          cacheHits += 1;
          nextEntries[relPath] = updated;
          return { hit: prev.contribution };
        }
        cacheMisses += 1;
        return {
          missSource: source,
          cacheMeta: {
            mtimeMs: st.mtimeMs,
            size: st.size,
            sha256,
          },
        };
      } catch {
        cacheMisses += 1;
        return undefined;
      }
    },
    recordScannedFile(relPath, absPath, contribution, precomputedMeta, sourceText) {
      try {
        const meta =
          precomputedMeta ??
          (() => {
            const st = statSync(absPath);
            const text = sourceText ?? readFileSync(absPath, "utf8");
            return {
              mtimeMs: st.mtimeMs,
              size: st.size,
              sha256: createHash("sha256").update(text, "utf8").digest("hex"),
            };
          })();
        nextEntries[relPath] = {
          ...meta,
          contribution,
        };
      } catch {
        // Ignore transient race if file disappeared mid-scan
      }
    },
  });

  const shouldWriteCache =
    options?.writeCache !== false &&
    nextPrimitivesSig !== undefined &&
    existsSync(kanonDirAbs) &&
    isWithinDirectory(workspaceRoot, cacheAbsPath);

  if (shouldWriteCache && nextPrimitivesSig !== undefined) {
    try {
      const payload: DiskFileScanCache = {
        version: CACHE_SCHEMA_VERSION,
        configHash,
        primitivesSignature: nextPrimitivesSig,
        entries: nextEntries,
      };
      atomicWriteFile(workspaceRoot, cacheAbsPath, JSON.stringify(payload), CACHE_FILE_NAME);
    } catch {
      // Cache persistence is best-effort and never blocks read operations
    }
  }

  return {
    ...result,
    cacheHits,
    cacheMisses,
  };
}
