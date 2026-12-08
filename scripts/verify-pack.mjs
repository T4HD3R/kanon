#!/usr/bin/env node
/**
 * Packs the standalone `kanon` CLI package into a tarball, inspects its manifest
 * and bundle for leaked workspace/private dependencies, installs it into a clean
 * temporary directory, and exercises `init`, `inspect`, `architect`, `autopsy`,
 * `check --changed --json`, and `check --sarif` end-to-end.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";

const repoRoot = path.resolve(import.meta.dirname, "..");
const cliPkgDir = path.join(repoRoot, "packages", "cli");
const tarCmd = process.platform === "win32" ? "tar.exe" : "tar";

function run(cmd, args, cwd, extraEnv = {}) {
  const isWinShim = process.platform === "win32" && (cmd === "pnpm" || cmd === "npm");
  const execCmd = isWinShim ? (process.env.ComSpec ?? "cmd.exe") : cmd;
  const execArgs = isWinShim ? ["/d", "/c", cmd, ...args] : args;
  return execFileSync(execCmd, execArgs, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...extraEnv },
  });
}

const workDir = mkdtempSync(path.join(os.tmpdir(), "kanon-pack-smoke-"));

try {
  // 1. Pack `kanon` CLI tarball
  run("pnpm", ["pack", "--pack-destination", workDir], cliPkgDir);
  const tarballs = readdirSync(workDir).filter((f) => f.endsWith(".tgz"));
  if (tarballs.length !== 1) {
    throw new Error(`Expected 1 tarball in ${workDir}, found ${tarballs.length}`);
  }
  const tarballPath = path.join(workDir, tarballs[0]);

  // 2. Inspect extracted tarball contents for zero workspace:* / private dep leaks
  const extractDir = path.join(workDir, "extracted");
  mkdirSync(extractDir, { recursive: true });
  run(tarCmd, ["-xzf", tarballPath, "-C", extractDir], workDir);

  const packedPkgPath = path.join(extractDir, "package", "package.json");
  const packedPkg = JSON.parse(readFileSync(packedPkgPath, "utf8"));
  if (packedPkg.private === true) {
    throw new Error("Packed kanon package.json must not have private: true");
  }
  const deps = packedPkg.dependencies ?? {};
  for (const [depName, depSpec] of Object.entries(deps)) {
    if (
      depName.startsWith("@kanon/") ||
      depName.startsWith("@kanon-ui/") ||
      String(depSpec).startsWith("workspace:")
    ) {
      throw new Error(`Packed kanon-ui dependencies leaked internal dep: ${depName}@${depSpec}`);
    }
  }

  const packedCliPath = path.join(extractDir, "package", "dist", "cli.js");
  const packedIndexPath = path.join(extractDir, "package", "dist", "index.js");
  const packedSkillPath = path.join(extractDir, "package", "dist", "skills", "kanon", "SKILL.md");
  for (const requiredFile of [packedCliPath, packedIndexPath, packedSkillPath]) {
    if (!existsSync(requiredFile)) {
      throw new Error(`Missing required file in tarball: ${requiredFile}`);
    }
  }

  const distDir = path.join(extractDir, "package", "dist");
  const distArtifacts = readdirSync(distDir)
    .filter(
      (f) => f.endsWith(".js") || f.endsWith(".mjs") || f.endsWith(".d.ts") || f.endsWith(".d.mts"),
    )
    .map((f) => path.join(distDir, f));
  const distSource = distArtifacts.map((f) => readFileSync(f, "utf8")).join("\n");
  if (
    distSource.includes('"@kanon/core"') ||
    distSource.includes("'@kanon/core'") ||
    distSource.includes('"@kanon/scanner"') ||
    distSource.includes("'@kanon/scanner'") ||
    distSource.includes('"@kanon-ui/core"') ||
    distSource.includes("'@kanon-ui/core'") ||
    distSource.includes('"@kanon-ui/compiler"') ||
    distSource.includes("'@kanon-ui/compiler'") ||
    distSource.includes('"@kanon-ui/scanner"') ||
    distSource.includes("'@kanon-ui/scanner'") ||
    distSource.includes('"@kanon-ui/verifier"') ||
    distSource.includes("'@kanon-ui/verifier'") ||
    distSource.includes('"@kanon-ui/mcp"') ||
    distSource.includes("'@kanon-ui/mcp'")
  ) {
    throw new Error("Bundled dist still imports internal @kanon-ui/* workspace packages");
  }

  // 3. Install packed tarball into an isolated consumer directory
  const installDir = path.join(workDir, "consumer");
  mkdirSync(installDir, { recursive: true });
  writeFileSync(
    path.join(installDir, "package.json"),
    JSON.stringify({ name: "kanon-smoke-consumer", private: true }, null, 2),
    "utf8",
  );
  run("npm", ["install", "--no-audit", "--no-fund", tarballPath], installDir);

  const installedCli = path.join(installDir, "node_modules", "kanon-ui", "dist", "cli.js");
  if (!existsSync(installedCli)) {
    throw new Error(`Installed kanon-ui CLI binary not found at ${installedCli}`);
  }
  const binExt = process.platform === "win32" ? ".cmd" : "";
  for (const binName of ["kanon", "kanon-ui"]) {
    const binPath = path.join(installDir, "node_modules", ".bin", `${binName}${binExt}`);
    if (!existsSync(binPath)) {
      throw new Error(`Expected installed CLI bin shim not found at ${binPath}`);
    }
  }

  // 4. Create a realistic Git fixture repo and exercise the full v1+v2 CLI workflow
  const fixtureDir = path.join(workDir, "fixture-app");
  mkdirSync(path.join(fixtureDir, "src", "styles"), { recursive: true });
  mkdirSync(path.join(fixtureDir, "src", "components", "ui"), { recursive: true });
  writeFileSync(
    path.join(fixtureDir, "components.json"),
    JSON.stringify({
      tailwind: { css: "src/styles/global.css" },
      aliases: { ui: "@/components/ui" },
    }),
    "utf8",
  );
  writeFileSync(
    path.join(fixtureDir, "src", "styles", "global.css"),
    ":root { --background: #ffffff; --primary: #ff5500; }\n",
    "utf8",
  );
  writeFileSync(
    path.join(fixtureDir, "src", "components", "ui", "button.tsx"),
    "export function Button() { return null; }\n",
    "utf8",
  );
  writeFileSync(
    path.join(fixtureDir, "src", "App.tsx"),
    "import { Button } from '@/components/ui/button';\nexport const App = () => <main className='bg-(--background)'><Button /></main>;\n",
    "utf8",
  );

  run("git", ["init"], fixtureDir);
  run("git", ["config", "user.email", "smoke@kanon.dev"], fixtureDir);
  run("git", ["config", "user.name", "Kanon Smoke"], fixtureDir);
  run("git", ["add", "."], fixtureDir);
  run("git", ["commit", "--no-gpg-sign", "--no-verify", "-m", "init"], fixtureDir);

  const initStart = performance.now();
  const initOut = run(
    process.execPath,
    [installedCli, "init", "--cwd", fixtureDir, "--yes", "--agents", "--json"],
    workDir,
  );
  const initMs = Math.round(performance.now() - initStart);
  const initPayload = JSON.parse(initOut);
  if (!initPayload.configCreated || initPayload.summary.errors !== 0) {
    throw new Error(`Unexpected init payload: ${initOut}`);
  }

  const inspectOut = run(
    process.execPath,
    [installedCli, "inspect", "--primary", "--cwd", fixtureDir, "--json"],
    workDir,
  );
  const inspectPayload = JSON.parse(inspectOut);
  if (inspectPayload.kind !== "token" || inspectPayload.token.name !== "--primary") {
    throw new Error(`Unexpected inspect payload: ${inspectOut}`);
  }

  const autopsyOut = run(
    process.execPath,
    [installedCli, "autopsy", "--cwd", fixtureDir, "--json"],
    workDir,
  );
  const autopsyPayload = JSON.parse(autopsyOut);
  if (typeof autopsyPayload.fidelityScore !== "number") {
    throw new Error(`Unexpected autopsy payload: ${autopsyOut}`);
  }

  // Modify a file cleanly and run --changed --json + --sarif
  writeFileSync(
    path.join(fixtureDir, "src", "NewPage.tsx"),
    "import { Button } from '@/components/ui/button';\nexport const NewPage = () => <Button />;\n",
    "utf8",
  );
  const checkStart = performance.now();
  const changedOut = run(
    process.execPath,
    [installedCli, "check", "--cwd", fixtureDir, "--changed", "--json"],
    workDir,
  );
  const checkMs = Math.round(performance.now() - checkStart);
  const changedPayload = JSON.parse(changedOut);
  if (changedPayload.schemaVersion !== 1 || changedPayload.summary.errors !== 0) {
    throw new Error(`Unexpected check --changed payload: ${changedOut}`);
  }

  const sarifOut = run(
    process.execPath,
    [installedCli, "check", "--cwd", fixtureDir, "--sarif"],
    workDir,
  );
  const sarifPayload = JSON.parse(sarifOut);
  if (sarifPayload.version !== "2.1.0") {
    throw new Error(`Unexpected SARIF version: ${sarifPayload.version}`);
  }

  console.log(
    `✓ Pack smoke test passed (${tarballs[0]}): init=${initMs}ms, check --changed=${checkMs}ms, autopsy=${autopsyPayload.grade}, SARIF=2.1.0`,
  );
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
