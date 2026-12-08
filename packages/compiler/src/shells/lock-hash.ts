import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  KANON_PATHS,
  KanonError,
  type LockedShellEntry,
  type ShellLockFile,
  ShellLockFileSchema,
  type SurfaceArchetype,
  type TopologyPreset,
} from "@kanon-ui/core";
import { parseSync } from "oxc-parser";
import { assertWithinWorkspace, atomicWriteFile } from "../workspace-guard.js";
import { getShellTemplateForSurface, type ShellTemplateSpec } from "./templates.js";

export const PHYSICS_CLASS_PREFIXES = [
  "h-dvh",
  "min-h-dvh",
  "h-screen",
  "min-h-screen",
  "w-screen",
  "w-full",
  "overflow-",
  "overscroll-",
  "select-",
  "shrink-0",
  "min-h-0",
  "min-w-0",
  "flex-1",
  "min-h-11",
  "min-w-11",
  "[-webkit-app-region:",
  "pt-[env(safe-area-inset-",
  "pb-[env(safe-area-inset-",
  "pt-[calc(",
  "pb-[calc(",
] as const;

function isPhysicsClassToken(token: string): boolean {
  if (token.includes("safe-area-inset-")) {
    return true;
  }
  return PHYSICS_CLASS_PREFIXES.some((prefix) =>
    prefix.endsWith("-") || prefix.endsWith(":") || prefix.endsWith("(")
      ? token.startsWith(prefix)
      : token === prefix,
  );
}

/**
 * Extracts ONLY unconditionally-evaluated class string literals (string literals, template quasis,
 * array elements, and top-level `cn(...)` / `clsx(...)` string arguments), ignoring conditional
 * branches (`false && "..."`, ternary branches) so dead-branch smuggling cannot spoof locked classes.
 */
function collectUnconditionalClassLiterals(node: unknown, out: string[]): void {
  if (!node || typeof node !== "object") {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectUnconditionalClassLiterals(item, out);
    }
    return;
  }
  const ast = node as Record<string, unknown>;
  const type = ast["type"];
  if (type === "JSXExpressionContainer") {
    collectUnconditionalClassLiterals(ast["expression"], out);
    return;
  }
  if (
    type === "TSAsExpression" ||
    type === "TSSatisfiesExpression" ||
    type === "ParenthesizedExpression"
  ) {
    collectUnconditionalClassLiterals(ast["expression"], out);
    return;
  }
  if (type === "Literal" && typeof ast["value"] === "string") {
    out.push(ast["value"]);
    return;
  }
  if (type === "TemplateLiteral" && Array.isArray(ast["quasis"])) {
    for (const q of ast["quasis"] as Array<{ value?: { raw?: string } }>) {
      if (typeof q.value?.raw === "string") {
        out.push(q.value.raw);
      }
    }
    return;
  }
  if (type === "ArrayExpression" && Array.isArray(ast["elements"])) {
    collectUnconditionalClassLiterals(ast["elements"], out);
    return;
  }
  if (type === "CallExpression" && Array.isArray(ast["arguments"])) {
    for (const arg of ast["arguments"]) {
      collectUnconditionalClassLiterals(arg, out);
    }
    return;
  }
  if (type === "BinaryExpression" && ast["operator"] === "+") {
    collectUnconditionalClassLiterals(ast["left"], out);
    collectUnconditionalClassLiterals(ast["right"], out);
  }
}

/**
 * Produces a formatting-invariant structural signature of a JSX `className` expression, capturing
 * logical/conditional wrappers (`LogicalExpression`, `ConditionalExpression`) so wrapping classes
 * in `false && "..."` always alters the SHA-256 hash.
 */
function serializeClassExprStructure(node: unknown): string {
  if (!node || typeof node !== "object") {
    return "";
  }
  const ast = node as Record<string, unknown>;
  const type = ast["type"];
  if (type === "JSXExpressionContainer") {
    return serializeClassExprStructure(ast["expression"]);
  }
  if (
    type === "TSAsExpression" ||
    type === "TSSatisfiesExpression" ||
    type === "ParenthesizedExpression"
  ) {
    return serializeClassExprStructure(ast["expression"]);
  }
  if (type === "Literal") {
    if (typeof ast["value"] === "string") {
      const physics = ast["value"]
        .split(/\s+/)
        .filter((t) => t.length > 0 && isPhysicsClassToken(t))
        .toSorted();
      return physics.length > 0 ? `LIT(${physics.join(",")})` : "";
    }
    return `PRIM(${String(ast["value"])})`;
  }
  if (type === "TemplateLiteral" && Array.isArray(ast["quasis"])) {
    const quasis = (ast["quasis"] as Array<{ value?: { raw?: string } }>)
      .flatMap((q) => (q.value?.raw ?? "").split(/\s+/))
      .filter((t) => t.length > 0 && isPhysicsClassToken(t))
      .toSorted();
    const exprs = Array.isArray(ast["expressions"])
      ? ast["expressions"].map(serializeClassExprStructure).filter(Boolean)
      : [];
    return `TPL(${quasis.join(",")}|${exprs.join(";")})`;
  }
  if (type === "LogicalExpression") {
    return `LOG(${String(ast["operator"])}:${serializeClassExprStructure(ast["left"])}:${serializeClassExprStructure(ast["right"])})`;
  }
  if (type === "ConditionalExpression") {
    return `COND(${serializeClassExprStructure(ast["test"])}?${serializeClassExprStructure(ast["consequent"])}:${serializeClassExprStructure(ast["alternate"])})`;
  }
  if (type === "CallExpression" && Array.isArray(ast["arguments"])) {
    const parts = ast["arguments"].map(serializeClassExprStructure).filter(Boolean);
    return `CALL(${parts.join(",")})`;
  }
  if (type === "ArrayExpression" && Array.isArray(ast["elements"])) {
    const parts = ast["elements"].map(serializeClassExprStructure).filter(Boolean);
    return `ARR(${parts.join(",")})`;
  }
  if (type === "Identifier" && typeof ast["name"] === "string") {
    return `ID(${ast["name"]})`;
  }
  return "";
}

function getJsxTagName(nameNode: unknown): string {
  if (!nameNode || typeof nameNode !== "object") {
    return "unknown";
  }
  const n = nameNode as Record<string, unknown>;
  if (n["type"] === "JSXIdentifier" && typeof n["name"] === "string") {
    return n["name"];
  }
  if (n["type"] === "JSXMemberExpression") {
    return `${getJsxTagName(n["object"])}.${getJsxTagName(n["property"])}`;
  }
  return "fragment";
}

export interface ParsedShellStructure {
  validSyntax: boolean;
  exportedNames: string[];
  compoundSlots: string[];
  rootClasses: string[];
  hash: string;
}

/**
 * Parses a TSX AppShell module with oxc-parser and computes a formatting-invariant SHA-256
 * structural AST hash over exported compound slots, JSX element depth/tags, `data-kanon-*`
 * attributes, and viewport/touch physics utility classes (including conditional class wrappers).
 */
export function inspectShellAstStructure(
  sourceCode: string,
  fileName = "shell.tsx",
): ParsedShellStructure {
  const parsed = parseSync(fileName, sourceCode, {
    sourceType: "module",
    lang: "tsx",
  });
  if (parsed.errors.length > 0) {
    return {
      validSyntax: false,
      exportedNames: [],
      compoundSlots: [],
      rootClasses: [],
      hash: "INVALID_SYNTAX",
    };
  }

  const records: string[] = [];
  const exportedNames = new Set<string>();
  const compoundSlots = new Set<string>();
  const rootClasses = new Set<string>();

  for (const exp of parsed.module.staticExports) {
    for (const entry of exp.entries) {
      if (!entry.isType && entry.exportName.name) {
        exportedNames.add(entry.exportName.name);
      }
    }
  }

  const walk = (node: unknown, jsxDepth: number): void => {
    if (!node || typeof node !== "object") {
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, jsxDepth);
      }
      return;
    }

    const ast = node as Record<string, unknown>;
    const type = ast["type"];

    // Detect `Object.assign(Root, { Titlebar, Body, ... })` compound slot surface
    if (type === "CallExpression") {
      const callee = ast["callee"] as Record<string, unknown> | undefined;
      const obj = callee?.["object"] as { type?: string; name?: string } | undefined;
      const prop = callee?.["property"] as { type?: string; name?: string } | undefined;
      const args = ast["arguments"];
      if (
        callee?.["type"] === "MemberExpression" &&
        obj?.name === "Object" &&
        prop?.name === "assign" &&
        Array.isArray(args) &&
        args[1] &&
        typeof args[1] === "object"
      ) {
        const slotObj = args[1] as { type?: string; properties?: Array<Record<string, unknown>> };
        if (slotObj.type === "ObjectExpression" && Array.isArray(slotObj.properties)) {
          for (const p of slotObj.properties) {
            const key = p["key"] as { type?: string; name?: string; value?: unknown } | undefined;
            const slotName =
              key?.type === "Identifier"
                ? key.name
                : key?.type === "Literal" && typeof key.value === "string"
                  ? key.value
                  : undefined;
            if (slotName) {
              compoundSlots.add(slotName);
            }
          }
        }
      }
    }

    if (type === "JSXElement") {
      const opening = ast["openingElement"] as Record<string, unknown> | undefined;
      const tagName = getJsxTagName(opening?.["name"]);
      const attrs = Array.isArray(opening?.["attributes"])
        ? (opening["attributes"] as Array<Record<string, unknown>>)
        : [];

      let kanonShell = "";
      let kanonSlot = "";
      let ariaLabel = "";
      const unconditionalClassLiterals: string[] = [];
      const classStructures: string[] = [];

      for (const attr of attrs) {
        if (attr["type"] !== "JSXAttribute") {
          walk(attr, jsxDepth + 1);
          continue;
        }
        const nameNode = attr["name"] as { type?: string; name?: string } | undefined;
        const attrName = nameNode?.type === "JSXIdentifier" ? nameNode.name : undefined;
        if (!attrName) {
          continue;
        }
        const strs: string[] = [];
        collectUnconditionalClassLiterals(attr["value"], strs);
        const joined = strs.join(" ").trim();
        if (attrName === "data-kanon-shell") {
          kanonShell = joined;
        } else if (attrName === "data-kanon-slot") {
          kanonSlot = joined;
        } else if (attrName === "aria-label") {
          ariaLabel = joined;
        } else if (attrName === "className" || attrName === "class") {
          unconditionalClassLiterals.push(...strs);
          const exprSig = serializeClassExprStructure(attr["value"]);
          if (exprSig) {
            classStructures.push(exprSig);
          }
        } else {
          // Walk nested JSX embedded inside prop values (e.g. `header={<div>...</div>}`)
          walk(attr["value"], jsxDepth + 1);
        }
      }

      const allTokens = unconditionalClassLiterals
        .flatMap((s) => s.split(/\s+/))
        .filter((t) => t.length > 0);
      if (kanonShell.length > 0) {
        for (const t of allTokens) {
          rootClasses.add(t);
        }
      }
      const physicsTokens = [...new Set(allTokens.filter(isPhysicsClassToken))].toSorted();
      records.push(
        `JSX:${jsxDepth}:${tagName}:shell=${kanonShell}:slot=${kanonSlot}:aria=${ariaLabel}:physics=[${physicsTokens.join(",")}]:expr=[${classStructures.join("|")}]`,
      );

      if (Array.isArray(ast["children"])) {
        walk(ast["children"], jsxDepth + 1);
      }
      return;
    }

    for (const [key, val] of Object.entries(ast)) {
      if (key === "type" || key === "start" || key === "end" || key === "loc") {
        continue;
      }
      if (val && typeof val === "object") {
        walk(val, jsxDepth);
      }
    }
  };

  walk(parsed.program, 0);

  const sortedExports = [...exportedNames].toSorted();
  const sortedSlots = [...compoundSlots].toSorted();
  records.unshift(`EXPORTS=[${sortedExports.join(",")}]:SLOTS=[${sortedSlots.join(",")}]`);

  const hash = createHash("sha256").update(records.join("\n"), "utf8").digest("hex");
  return {
    validSyntax: true,
    exportedNames: sortedExports,
    compoundSlots: sortedSlots,
    rootClasses: [...rootClasses].toSorted(),
    hash,
  };
}

export function computeShellStructuralHash(sourceCode: string, fileName = "shell.tsx"): string {
  return inspectShellAstStructure(sourceCode, fileName).hash;
}

export function loadShellLockFile(cwd: string, workspaceRoot: string): ShellLockFile | undefined {
  const lockPath = path.resolve(cwd, KANON_PATHS.lock);
  if (!existsSync(lockPath)) {
    return undefined;
  }
  assertWithinWorkspace(workspaceRoot, lockPath, KANON_PATHS.lock);
  try {
    const raw = JSON.parse(readFileSync(lockPath, "utf8")) as unknown;
    return ShellLockFileSchema.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new KanonError("KANON_INVALID_LOCK", `Invalid ${KANON_PATHS.lock}: ${msg}`, {
      hint: "Run `kanon architect --restore-shells` or fix .kanon/lock.json.",
      cause: err,
    });
  }
}

export interface ShellTamperViolation {
  shellId: string;
  file: string;
  reason: string;
}

/**
 * Verifies every active locked AppShell in `.kanon/lock.json` (`unlockedByHuman === false`)
 * against disk for workspace containment, file existence, required slot exports, locked root
 * physics classes, and AST hash.
 */
export function verifyLockedShells(
  rootDir: string,
  lockFile: ShellLockFile | undefined,
  workspaceRoot = rootDir,
): ShellTamperViolation[] {
  if (!lockFile || lockFile.shells.length === 0) {
    return [];
  }
  const violations: ShellTamperViolation[] = [];

  for (const entry of lockFile.shells) {
    if (entry.unlockedByHuman) {
      continue;
    }
    const absFile = path.resolve(rootDir, entry.file);
    assertWithinWorkspace(workspaceRoot, absFile, `locked AppShell "${entry.file}"`);

    if (!existsSync(absFile)) {
      violations.push({
        shellId: entry.shellId,
        file: entry.file,
        reason: `Locked AppShell file "${entry.file}" was deleted while locked in ${KANON_PATHS.lock}.`,
      });
      continue;
    }

    const source = readFileSync(absFile, "utf8");
    const inspected = inspectShellAstStructure(source, absFile);
    if (!inspected.validSyntax) {
      violations.push({
        shellId: entry.shellId,
        file: entry.file,
        reason: `Locked AppShell "${entry.file}" contains TSX syntax errors.`,
      });
      continue;
    }

    const missingSlots = entry.requiredSlots.filter((s) => !inspected.compoundSlots.includes(s));
    if (missingSlots.length > 0) {
      violations.push({
        shellId: entry.shellId,
        file: entry.file,
        reason: `Locked AppShell "${entry.shellId}" is missing required compound slot(s): ${missingSlots.join(", ")}.`,
      });
      continue;
    }

    const missingRootClasses = entry.lockedRootClasses.filter(
      (c) => !inspected.rootClasses.includes(c),
    );
    if (missingRootClasses.length > 0) {
      violations.push({
        shellId: entry.shellId,
        file: entry.file,
        reason: `Locked AppShell "${entry.shellId}" lost viewport physics class(es): ${missingRootClasses.join(", ")}.`,
      });
      continue;
    }

    if (inspected.hash !== entry.structuralAstHash) {
      violations.push({
        shellId: entry.shellId,
        file: entry.file,
        reason: `Locked AppShell "${entry.shellId}" structural AST physics differed from ${KANON_PATHS.lock} without human unlock.`,
      });
    }
  }

  return violations;
}

export interface ScaffoldShellOptions {
  cwd: string;
  rootDir: string;
  workspaceRoot: string;
  shellDir: string;
  surface: SurfaceArchetype;
  topology?: TopologyPreset | undefined;
  canonId: string;
  restoreOnly?: boolean | undefined;
}

export interface ScaffoldShellResult {
  template: ShellTemplateSpec;
  entry: LockedShellEntry;
  mode: "created" | "updated" | "preserved-unlocked";
}

export function scaffoldSurfaceShell(options: ScaffoldShellOptions): ScaffoldShellResult {
  if (!/^[a-z0-9-]+$/.test(options.canonId)) {
    throw new KanonError(
      "KANON_INVALID_CANON",
      `Invalid canonId "${options.canonId}" for AppShell header (expected lowercase alphanumeric kebab-case).`,
    );
  }

  const template = getShellTemplateForSurface(options.surface);
  const relFile = path.posix.join(
    options.shellDir.replace(/\\/g, "/").replace(/\/+$/, ""),
    template.defaultFileName,
  );
  const absShellFile = path.resolve(options.rootDir, relFile);
  const lockPath = path.resolve(options.cwd, KANON_PATHS.lock);

  assertWithinWorkspace(options.workspaceRoot, absShellFile, "AppShell file");
  assertWithinWorkspace(options.workspaceRoot, lockPath, KANON_PATHS.lock);

  const existingLock = loadShellLockFile(options.cwd, options.workspaceRoot) ?? {
    version: 1 as const,
    shells: [],
  };
  const prevEntry = existingLock.shells.find((s) => s.shellId === template.shellId);

  if (prevEntry?.unlockedByHuman && !options.restoreOnly && existsSync(absShellFile)) {
    return {
      template,
      entry: prevEntry,
      mode: "preserved-unlocked",
    };
  }

  const existed = existsSync(absShellFile);
  const tsxSource = template.renderTsxSource(options.canonId);
  const structuralAstHash = computeShellStructuralHash(tsxSource, absShellFile);
  atomicWriteFile(options.workspaceRoot, absShellFile, tsxSource, "AppShell file");

  const nextEntry: LockedShellEntry = {
    shellId: template.shellId,
    file: relFile,
    surface: options.surface,
    topology: options.topology ?? template.defaultTopology,
    canonId: options.canonId,
    requiredSlots: [...template.requiredSlots],
    lockedRootClasses: [...template.lockedRootClasses],
    structuralAstHash,
    unlockedByHuman: false,
    lockedAt: new Date().toISOString(),
  };

  const otherShells = existingLock.shells.filter((s) => s.shellId !== template.shellId);
  const nextLock: ShellLockFile = {
    version: 1,
    shells: [...otherShells, nextEntry].toSorted((a, b) => a.shellId.localeCompare(b.shellId)),
  };
  atomicWriteFile(
    options.workspaceRoot,
    lockPath,
    `${JSON.stringify(nextLock, null, 2)}\n`,
    KANON_PATHS.lock,
  );

  return {
    template,
    entry: nextEntry,
    mode: existed ? "updated" : "created",
  };
}

export function updateShellLockState(options: {
  cwd: string;
  rootDir: string;
  workspaceRoot: string;
  targetShell?: string | undefined;
  relock: boolean;
}): LockedShellEntry[] {
  const lockFile = loadShellLockFile(options.cwd, options.workspaceRoot);
  if (!lockFile || lockFile.shells.length === 0) {
    throw new KanonError("KANON_INVALID_LOCK", `No locked shells found in ${KANON_PATHS.lock}.`, {
      hint: "Run `kanon architect` first to scaffold a Surface AppShell.",
    });
  }

  const matched: LockedShellEntry[] = [];
  const nextShells: LockedShellEntry[] = [];
  for (const entry of lockFile.shells) {
    const isTarget =
      !options.targetShell ||
      entry.shellId === options.targetShell ||
      entry.file === options.targetShell ||
      path.basename(entry.file, ".tsx") === options.targetShell;
    if (!isTarget) {
      nextShells.push(entry);
      continue;
    }

    if (!options.relock) {
      const updated: LockedShellEntry = {
        ...entry,
        unlockedByHuman: true,
        lockedAt: new Date().toISOString(),
      };
      matched.push(updated);
      nextShells.push(updated);
      continue;
    }

    const absFile = path.resolve(options.rootDir, entry.file);
    assertWithinWorkspace(options.workspaceRoot, absFile, `locked AppShell "${entry.file}"`);
    if (!existsSync(absFile)) {
      throw new KanonError(
        "KANON_INVALID_LOCK",
        `Cannot relock missing AppShell file "${entry.file}".`,
      );
    }
    const source = readFileSync(absFile, "utf8");
    const inspected = inspectShellAstStructure(source, absFile);
    if (!inspected.validSyntax) {
      throw new KanonError(
        "KANON_INVALID_LOCK",
        `Cannot relock "${entry.file}" while it contains syntax errors.`,
      );
    }

    // Preserve required slots that still exist rather than promoting optional slots (e.g. Rail/Inspector) into requiredSlots
    const preservedRequiredSlots = entry.requiredSlots.filter((s) =>
      inspected.compoundSlots.includes(s),
    );
    const nextRequiredSlots =
      preservedRequiredSlots.length > 0
        ? preservedRequiredSlots
        : inspected.compoundSlots.length > 0
          ? inspected.compoundSlots
          : entry.requiredSlots;

    // Recompute lockedRootClasses from the relocked shell's actual physics classes so intentional human edits verify cleanly
    const inspectedPhysicsRoot = inspected.rootClasses.filter(isPhysicsClassToken);
    const nextLockedRootClasses =
      inspectedPhysicsRoot.length > 0
        ? inspectedPhysicsRoot
        : inspected.rootClasses.length > 0
          ? inspected.rootClasses
          : entry.lockedRootClasses;

    const resealed: LockedShellEntry = {
      ...entry,
      requiredSlots: nextRequiredSlots,
      lockedRootClasses: nextLockedRootClasses,
      structuralAstHash: inspected.hash,
      unlockedByHuman: false,
      lockedAt: new Date().toISOString(),
    };
    matched.push(resealed);
    nextShells.push(resealed);
  }

  if (matched.length === 0) {
    throw new KanonError(
      "KANON_INVALID_LOCK",
      `No locked shell matched "${options.targetShell ?? ""}" in ${KANON_PATHS.lock}.`,
    );
  }

  const lockPath = path.resolve(options.cwd, KANON_PATHS.lock);
  atomicWriteFile(
    options.workspaceRoot,
    lockPath,
    `${JSON.stringify({ version: 1, shells: nextShells }, null, 2)}\n`,
    KANON_PATHS.lock,
  );
  return matched;
}
