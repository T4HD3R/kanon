#!/usr/bin/env node
/**
 * Real-world false-positive regression suite against pinned open-source shadcn/ui repositories.
 *
 * Clones each repo at its pinned commit SHA (without installing node_modules so the built-in
 * Tailwind v4 default theme fallback is exercised too), runs the built `kanon-ui` CLI
 * with `--json --no-baseline`, and asserts zero false positives across all target checks.
 *
 * Usage:
 *   node scripts/fp-suite.mjs
 *   KANON_FP_CACHE=/tmp/kanon-fp-cache node scripts/fp-suite.mjs
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { CheckReportSchema } from "../packages/core/dist/index.js";

const repoRoot = path.resolve(import.meta.dirname, "..");
const cliBin = path.join(repoRoot, "packages", "cli", "dist", "cli.js");
const userSuffix = typeof process.getuid === "function" ? String(process.getuid()) : "user";
const cacheDir = process.env["KANON_FP_CACHE"]
  ? path.resolve(process.env["KANON_FP_CACHE"])
  : path.join(os.tmpdir(), `kanon-fp-suite-cache-${userSuffix}`);

if (!existsSync(cliBin)) {
  throw new Error(`Built CLI not found at ${cliBin}. Run "pnpm build" first.`);
}

const REPOS = [
  {
    name: "shadcn-admin",
    url: "https://github.com/satnaing/shadcn-admin.git",
    sha: "0b401cae16ef309cf79a1fe1638f46c4778f06fa",
    cwd: ".",
    assert(report) {
      const undefTok = report.diagnostics.filter((d) => d.ruleId === "kanon/undefined-token");
      const undefUtil = report.diagnostics.filter((d) => d.ruleId === "kanon/undefined-utility");
      const unused = report.diagnostics.filter((d) => d.ruleId === "kanon/unused-primitive");
      assertZero("shadcn-admin undefined-token", undefTok);
      // Verified upstream bug in shadcn-admin@0b401ca: `text-md` is neither a Tailwind default nor defined in CSS
      assertExactFingerprints("shadcn-admin undefined-utility", undefUtil, [
        "kanon/undefined-utility::src/features/settings/components/sidebar-nav.tsx::text-md",
      ]);
      assertZero("shadcn-admin unused-primitive (skeleton imported by sidebar)", unused);
    },
  },
  {
    name: "next-shadcn-dashboard-starter",
    url: "https://github.com/Kiranism/next-shadcn-dashboard-starter.git",
    sha: "e555ff9d6a985888fd36268df8eb197e1c3602ae",
    cwd: ".",
    assert(report) {
      const undefTok = report.diagnostics.filter((d) => d.ruleId === "kanon/undefined-token");
      const undefUtil = report.diagnostics.filter((d) => d.ruleId === "kanon/undefined-utility");
      assertZero("next-shadcn-dashboard-starter undefined-token", undefTok);
      assertZero("next-shadcn-dashboard-starter undefined-utility", undefUtil);
      const primMismatch = report.diagnostics.filter(
        (d) => d.ruleId === "kanon/primitive-api-mismatch",
      );
      assertZero(
        "next-shadcn-dashboard-starter primitive-api-mismatch (Sidebar variant)",
        primMismatch,
      );

      const unusedNames = new Set(
        report.diagnostics
          .filter((d) => d.ruleId === "kanon/unused-primitive")
          .map((d) => d.fingerprint.split("::").at(-1)),
      );
      for (const mustBeUsed of ["toggle", "input-group", "info-button"]) {
        if (unusedNames.has(mustBeUsed)) {
          throw new Error(
            `next-shadcn-dashboard-starter: "${mustBeUsed}" falsely reported as unused-primitive`,
          );
        }
      }

      const shadowLocations = report.diagnostics
        .filter((d) => d.ruleId === "kanon/shadow-ui")
        .flatMap((d) => d.locations ?? [{ file: d.file, line: d.line }]);
      const forbiddenShadow = new Set([
        "src/components/file-uploader.tsx:201",
        "src/features/chat/components/message-composer.tsx:84",
        "src/components/forms/fields/color-field.tsx:15",
      ]);
      for (const hit of shadowLocations) {
        const key = `${hit.file}:${hit.line}`;
        if (forbiddenShadow.has(key)) {
          throw new Error(`next-shadcn-dashboard-starter: shadow-ui FP at ${key}`);
        }
      }
    },
  },
  {
    name: "saas-starter",
    url: "https://github.com/nextjs/saas-starter.git",
    sha: "6e33e58b1e553a41fe22e6b941a7229a002de361",
    cwd: ".",
    assert(report) {
      const undefTok = report.diagnostics.filter((d) => d.ruleId === "kanon/undefined-token");
      const undefUtil = report.diagnostics.filter((d) => d.ruleId === "kanon/undefined-utility");
      assertZero("saas-starter undefined-token", undefTok);
      assertZero("saas-starter undefined-utility", undefUtil);
      assertZero(
        "saas-starter CI-blocking errors",
        report.diagnostics.filter((d) => d.severity === "error"),
      );

      const shadowLocations = report.diagnostics
        .filter((d) => d.ruleId === "kanon/shadow-ui")
        .flatMap((d) => d.locations ?? [{ file: d.file, line: d.line }]);
      const hiddenInputLines = new Set([
        "app/(login)/login.tsx:38",
        "app/(login)/login.tsx:39",
        "app/(login)/login.tsx:40",
        "app/(dashboard)/dashboard/page.tsx:158",
        "app/(dashboard)/pricing/page.tsx:89",
      ]);
      for (const hit of shadowLocations) {
        const key = `${hit.file}:${hit.line}`;
        if (hiddenInputLines.has(key)) {
          throw new Error(`saas-starter: hidden input shadow-ui FP at ${key}`);
        }
      }
    },
  },
  {
    name: "shadcn-ui-v4",
    url: "https://github.com/shadcn-ui/ui.git",
    sha: "0e5b2e621a9ee4cf6a604bbe6c5c0d5b70561eb4",
    cwd: "apps/v4",
    assert(report) {
      const undefTok = report.diagnostics.filter((d) => d.ruleId === "kanon/undefined-token");
      const undefUtil = report.diagnostics.filter((d) => d.ruleId === "kanon/undefined-utility");
      assertZero("shadcn-ui/ui apps/v4 undefined-token", undefTok);
      // Verified upstream bug in shadcn-ui/ui@0e5b2e6: `bg-chart-6` has no `--chart-6` / `--color-chart-6` definition
      assertExactFingerprints("shadcn-ui/ui apps/v4 undefined-utility", undefUtil, [
        "kanon/undefined-utility::app/(app)/(root)/cards/contribution-history.tsx::bg-chart-6",
      ]);

      const unused = report.diagnostics.filter((d) => d.ruleId === "kanon/unused-primitive");
      for (const d of unused) {
        if (d.file.includes("_registry")) {
          throw new Error(`shadcn-ui/ui apps/v4: non-component _registry reported: ${d.file}`);
        }
      }
    },
  },
];

function assertZero(label, items) {
  if (items.length > 0) {
    const sample = items
      .slice(0, 8)
      .map((d) => `  - ${d.file}:${d.line}:${d.column ?? 1} ${d.message}`)
      .join("\n");
    throw new Error(`Expected 0 ${label}, got ${items.length}:\n${sample}`);
  }
}

function assertExactFingerprints(label, items, expected) {
  const actual = items.map((d) => d.fingerprint).toSorted();
  const want = [...expected].toSorted();
  if (actual.length !== want.length || actual.some((v, idx) => v !== want[idx])) {
    throw new Error(
      `Unexpected ${label} fingerprints.\nExpected: ${JSON.stringify(want)}\nActual:   ${JSON.stringify(actual)}`,
    );
  }
}

function runGit(args, cwd) {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function ensurePinnedRepo(repo) {
  const dir = path.join(cacheDir, repo.name);
  mkdirSync(cacheDir, { recursive: true });
  if (!existsSync(path.join(dir, ".git"))) {
    mkdirSync(dir, { recursive: true });
    runGit(["init"], dir);
    runGit(["remote", "add", "origin", repo.url], dir);
  }
  let head = "";
  try {
    head = runGit(["rev-parse", "HEAD"], dir).trim();
  } catch {
    head = "";
  }
  if (head !== repo.sha) {
    console.log(`Fetching ${repo.name}@${repo.sha.slice(0, 7)}...`);
    runGit(["fetch", "--depth", "1", "origin", repo.sha], dir);
    runGit(["checkout", "--force", "FETCH_HEAD"], dir);
  }
  return path.resolve(dir, repo.cwd);
}

function runKanonCheck(targetDir) {
  try {
    const stdout = execFileSync(
      process.execPath,
      [cliBin, "check", "--cwd", targetDir, "--no-baseline", "--json"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 20 * 1024 * 1024 },
    );
    return { exitCode: 0, stdout };
  } catch (err) {
    const status = typeof err?.status === "number" ? err.status : 2;
    const stdout = typeof err?.stdout === "string" ? err.stdout : "";
    return { exitCode: status, stdout };
  }
}

for (const repo of REPOS) {
  const targetDir = ensurePinnedRepo(repo);
  const { exitCode, stdout } = runKanonCheck(targetDir);
  if (exitCode !== 0 && exitCode !== 1) {
    throw new Error(`${repo.name}: unexpected exit code ${exitCode}\n${stdout}`);
  }
  const report = CheckReportSchema.parse(JSON.parse(stdout));
  repo.assert(report);
  console.log(
    `✓ ${repo.name}@${repo.sha.slice(0, 7)}: ${report.summary.files} files, ${report.summary.errors} errors, ${report.summary.warnings} warnings, ${report.durationMs}ms`,
  );
}

console.log("✓ All real-world FP regression assertions passed.");
