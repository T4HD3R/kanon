import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { CheckReportSchema, ErrorReportSchema, KANON_PATHS } from "@kanon-ui/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProgram, getCliVersion, runCli } from "./index.js";

const tempDirs: string[] = [];

function createFixtureRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kanon-cli-"));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("kanon cli", () => {
  it("registers init, scan, inspect, sync, and check commands with Phase 2 options and reads version from package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string;
    };
    expect(getCliVersion()).toBe(pkg.version);

    const program = createProgram();
    expect(program.name()).toBe("kanon");
    expect(program.version()).toBe(getCliVersion());

    const names = program.commands.map((cmd) => cmd.name());
    expect(names).toEqual(expect.arrayContaining(["init", "scan", "inspect", "sync", "check"]));

    const initCmd = program.commands.find((cmd) => cmd.name() === "init");
    expect(initCmd?.options.map((o) => o.long)).toEqual(
      expect.arrayContaining(["--yes", "--baseline", "--agents", "--json"]),
    );

    const inspectCmd = program.commands.find((cmd) => cmd.name() === "inspect");
    expect(inspectCmd?.options.map((o) => o.long)).toEqual(expect.arrayContaining(["--json"]));

    const syncCmd = program.commands.find((cmd) => cmd.name() === "sync");
    expect(syncCmd?.options.map((o) => o.long)).toEqual(
      expect.arrayContaining(["--init-block", "--json"]),
    );

    const checkCmd = program.commands.find((cmd) => cmd.name() === "check");
    const flags = checkCmd?.options.map((o) => o.long) ?? [];
    expect(flags).toEqual(
      expect.arrayContaining([
        "--changed",
        "--update-baseline",
        "--no-baseline",
        "--fail-on-regression",
        "--allow-empty",
        "--html",
        "--format",
        "--json",
        "--sarif",
      ]),
    );
  });

  it("runs init --yes --agents --json to create config, cache, baseline, and AGENTS.md block", async () => {
    const repo = createFixtureRepo({
      "package.json": JSON.stringify({ devDependencies: { oxlint: "^1.0.0" } }),
      "components.json": JSON.stringify({
        tailwind: { css: "src/styles/global.css" },
        aliases: { ui: "@/components/ui" },
      }),
      "src/styles/global.css": ":root { --primary: #ff5500; }\n",
      "src/components/ui/button.tsx": "export function Button() { return null; }\n",
      "src/App.tsx": "export function App() { return <button type='button'>Raw</button>; }\n",
    });

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
      logs.push(String(msg ?? ""));
    });

    await createProgram().parseAsync([
      "node",
      "kanon",
      "init",
      "--cwd",
      repo,
      "--yes",
      "--agents",
      "--json",
    ]);

    const payload = JSON.parse(logs.join("\n")) as {
      configCreated: boolean;
      baselineFrozen: number;
      tooling: { hasOxlint: boolean; hasComponentsJson: boolean };
      agentsSync: { mode: string };
    };
    expect(payload.configCreated).toBe(true);
    expect(payload.baselineFrozen).toBeGreaterThan(0);
    expect(payload.tooling.hasOxlint).toBe(true);
    expect(payload.tooling.hasComponentsJson).toBe(true);
    expect(payload.agentsSync.mode).toBe("created");

    expect(existsSync(path.join(repo, KANON_PATHS.config))).toBe(true);
    expect(existsSync(path.join(repo, KANON_PATHS.baseline))).toBe(true);
    expect(existsSync(path.join(repo, KANON_PATHS.context))).toBe(true);
    expect(readFileSync(path.join(repo, "AGENTS.md"), "utf8")).toContain("kanon:agents:start");
  });

  it("runs inspect on primitives/tokens and sets exitCode=1 when missing", async () => {
    const repo = createFixtureRepo({
      "components.json": JSON.stringify({
        tailwind: { css: "src/styles/global.css" },
        aliases: { ui: "@/components/ui" },
      }),
      "src/styles/global.css": ":root { --primary: #ff5500; }\n",
      "src/components/ui/button.tsx": "export function Button() { return null; }\n",
      "src/App.tsx":
        "import { Button } from '@/components/ui/button'; export const App = () => <Button />;\n",
    });

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
      logs.push(String(msg ?? ""));
    });

    await createProgram().parseAsync([
      "node",
      "kanon",
      "inspect",
      "button",
      "--cwd",
      repo,
      "--json",
    ]);
    const primPayload = JSON.parse(logs.join("\n")) as { kind: string; importPath: string };
    expect(primPayload.kind).toBe("primitive");
    expect(primPayload.importPath).toBe("@/components/ui/button");
    expect(process.exitCode).toBeUndefined();

    // Direct `--primary` token inspection works without requiring `--` separator
    logs.length = 0;
    await createProgram().parseAsync([
      "node",
      "kanon",
      "inspect",
      "--primary",
      "--cwd",
      repo,
      "--json",
    ]);
    const tokenPayload = JSON.parse(logs.join("\n")) as { kind: string; token: { name: string } };
    expect(tokenPayload.kind).toBe("token");
    expect(tokenPayload.token.name).toBe("--primary");
    expect(process.exitCode).toBeUndefined();

    logs.length = 0;
    await createProgram().parseAsync([
      "node",
      "kanon",
      "inspect",
      "--does-not-exist",
      "--cwd",
      repo,
      "--json",
    ]);
    const missingPayload = JSON.parse(logs.join("\n")) as { kind: string };
    expect(missingPayload.kind).toBe("not-found");
    expect(process.exitCode).toBe(1);

    // Supports `{ from: "user" }` argv mode
    process.exitCode = undefined;
    logs.length = 0;
    await createProgram().parseAsync(["inspect", "--primary", "--cwd", repo, "--json"], {
      from: "user",
    });
    const userModePayload = JSON.parse(logs.join("\n")) as { kind: string };
    expect(userModePayload.kind).toBe("token");

    // Rejects typo'd unknown flags before a positional target instead of misreporting too many args
    const strictProgram = createProgram();
    strictProgram.exitOverride();
    for (const cmd of strictProgram.commands) {
      cmd.exitOverride();
      cmd.configureOutput({ writeErr: () => {} });
    }
    await expect(
      strictProgram.parseAsync(["node", "kanon", "inspect", "--jsn", "button", "--cwd", repo]),
    ).rejects.toThrow(/unknown option '--jsn'/i);

    // Does not corrupt non-inspect commands whose option value happens to be named "inspect"
    const inspectDir = path.join(repo, "inspect");
    mkdirSync(path.join(inspectDir, "src", "styles"), { recursive: true });
    writeFileSync(
      path.join(inspectDir, "src", "styles", "global.css"),
      ":root { --primary: #ff5500; }\n",
      "utf8",
    );
    const prevCwd = process.cwd();
    try {
      process.chdir(repo);
      logs.length = 0;
      await createProgram().parseAsync([
        "node",
        "kanon",
        "check",
        "--cwd",
        "inspect",
        "--no-baseline",
        "--json",
      ]);
      const checkPayload = CheckReportSchema.parse(JSON.parse(logs.join("\n")));
      expect(checkPayload.summary.errors).toBe(0);
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("supports check --changed and rejects combining --changed with --update-baseline", async () => {
    const repo = createFixtureRepo({
      "src/styles/global.css": ":root { --primary: #ff5500; }\n",
      "src/components/ui/button.tsx": "export function Button() { return null; }\n",
      "src/Legacy.tsx":
        "export function Legacy() { return <div className='bg-(--legacy-missing)' />; }\n",
      "src/Clean.tsx":
        "import { Button } from '@/components/ui/button'; export const Clean = () => <Button />;\n",
    });

    const git = (args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git(["init"]);
    git(["config", "user.email", "test@kanon.dev"]);
    git(["config", "user.name", "Kanon Test"]);
    git(["add", "."]);
    git(["commit", "--no-gpg-sign", "--no-verify", "-m", "init"]);

    // Modify only Clean.tsx cleanly: Legacy.tsx error should not block --changed
    writeFileSync(
      path.join(repo, "src/Clean.tsx"),
      "import { Button } from '@/components/ui/button'; export const Clean = () => <Button />;\n// ok\n",
      "utf8",
    );

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
      logs.push(String(msg ?? ""));
    });

    await createProgram().parseAsync([
      "node",
      "kanon",
      "check",
      "--cwd",
      repo,
      "--changed",
      "--json",
    ]);
    const report = CheckReportSchema.parse(JSON.parse(logs.join("\n")));
    expect(report.summary.errors).toBe(0);
    expect(process.exitCode).toBeUndefined();

    await expect(
      createProgram().parseAsync([
        "node",
        "kanon",
        "check",
        "--cwd",
        repo,
        "--changed",
        "--update-baseline",
      ]),
    ).rejects.toThrow(/cannot be combined/i);
  });

  it("writes --html to default cache path and rejects writing outside repository boundary", async () => {
    const repo = createFixtureRepo({
      "src/styles/global.css": ":root { --primary: #ff5500; }\n",
      "src/App.tsx": "export const App = () => <main className='bg-(--primary)' />;\n",
    });

    vi.spyOn(console, "log").mockImplementation(() => {});

    await createProgram().parseAsync(["node", "kanon", "check", "--cwd", repo, "--html"]);
    expect(existsSync(path.join(repo, KANON_PATHS.reportHtml))).toBe(true);

    await expect(
      createProgram().parseAsync([
        "node",
        "kanon",
        "check",
        "--cwd",
        repo,
        "--html",
        "../outside-report.html",
      ]),
    ).rejects.toThrow(/outside repository boundary/i);
  });

  it("keeps init --yes and subsequent check consistent on repositories without a CSS entry", async () => {
    const repo = createFixtureRepo({
      "src/App.tsx": "export const App = () => <div>No Tailwind here</div>;\n",
    });

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
      logs.push(String(msg ?? ""));
    });

    await createProgram().parseAsync(["node", "kanon", "init", "--cwd", repo, "--yes", "--json"]);
    logs.length = 0;
    await createProgram().parseAsync(["node", "kanon", "check", "--cwd", repo, "--json"]);
    const report = CheckReportSchema.parse(JSON.parse(logs.join("\n")));
    expect(report.summary.errors).toBe(0);
    expect(process.exitCode).toBeUndefined();
  });

  it("enforces exit code 2 and structured ErrorReport JSON envelope on invalid usage, config, or empty directories", async () => {
    const logs: string[] = [];
    const errs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
      logs.push(String(msg ?? ""));
    });
    vi.spyOn(console, "error").mockImplementation((msg?: unknown) => {
      errs.push(String(msg ?? ""));
    });

    // 1. Nonexistent --cwd with --json -> exit 2 + KANON_INVALID_CWD
    const missingDir = path.join(os.tmpdir(), `kanon-does-not-exist-${Date.now()}`);
    await runCli(["node", "kanon", "check", "--cwd", missingDir, "--json"]);
    expect(process.exitCode).toBe(2);
    const missingErr = ErrorReportSchema.parse(JSON.parse(logs.join("\n")));
    expect(missingErr.error.code).toBe("KANON_INVALID_CWD");

    // 2. Conflicting --json and --sarif -> exit 2 + KANON_CONFLICTING_FLAGS
    process.exitCode = undefined;
    logs.length = 0;
    const emptyRepo = createFixtureRepo({});
    await runCli(["node", "kanon", "check", "--cwd", emptyRepo, "--json", "--sarif"]);
    expect(process.exitCode).toBe(2);
    const flagErr = ErrorReportSchema.parse(JSON.parse(logs.join("\n")));
    expect(flagErr.error.code).toBe("KANON_CONFLICTING_FLAGS");

    // 3. Unknown CLI option -> exit 2 + KANON_CONFLICTING_FLAGS
    process.exitCode = undefined;
    logs.length = 0;
    await runCli(["node", "kanon", "check", "--cwd", emptyRepo, "--json", "--bogus-flag"]);
    expect(process.exitCode).toBe(2);
    const optErr = ErrorReportSchema.parse(JSON.parse(logs.join("\n")));
    expect(optErr.error.code).toBe("KANON_CONFLICTING_FLAGS");

    // 4. Empty directory without --allow-empty -> exit 2 + KANON_NO_SURFACE
    process.exitCode = undefined;
    logs.length = 0;
    await runCli(["node", "kanon", "check", "--cwd", emptyRepo, "--json"]);
    expect(process.exitCode).toBe(2);
    const emptyErr = ErrorReportSchema.parse(JSON.parse(logs.join("\n")));
    expect(emptyErr.error.code).toBe("KANON_NO_SURFACE");

    // 5. Empty directory WITH --allow-empty -> exit 0
    process.exitCode = undefined;
    logs.length = 0;
    await runCli(["node", "kanon", "check", "--cwd", emptyRepo, "--allow-empty", "--format=json"]);
    expect(process.exitCode).toBeUndefined();
    const allowedReport = CheckReportSchema.parse(JSON.parse(logs.join("\n")));
    expect(allowedReport.summary.files).toBe(0);

    // 6. Invalid .kanon/config.json in text mode -> exit 2 + stderr diagnostic
    process.exitCode = undefined;
    errs.length = 0;
    const badCfgRepo = createFixtureRepo({
      ".kanon/config.json": "{ not-json",
    });
    await runCli(["node", "kanon", "check", "--cwd", badCfgRepo]);
    expect(process.exitCode).toBe(2);
    expect(errs.join("\n")).toContain("[KANON_INVALID_CONFIG]");

    // 7. Unknown git ref -> exit 2 + KANON_GIT_BAD_REF
    process.exitCode = undefined;
    logs.length = 0;
    const gitRepo = createFixtureRepo({
      "src/styles/global.css": ":root { --primary: #ff5500; }\n",
      "src/App.tsx": "export const App = () => <main className='bg-(--primary)' />;\n",
    });
    execFileSync("git", ["init"], { cwd: gitRepo, stdio: "ignore" });
    await runCli(["node", "kanon", "check", "--cwd", gitRepo, "--changed", "nosuchref", "--json"]);
    expect(process.exitCode).toBe(2);
    const gitErr = ErrorReportSchema.parse(JSON.parse(logs.join("\n")));
    expect(gitErr.error.code).toBe("KANON_GIT_BAD_REF");

    // 8. --format sarif produces valid SARIF 2.1.0
    process.exitCode = undefined;
    logs.length = 0;
    await runCli(["node", "kanon", "check", "--cwd", gitRepo, "--format", "sarif"]);
    expect(process.exitCode).toBeUndefined();
    const sarif = JSON.parse(logs.join("\n")) as { version?: string };
    expect(sarif.version).toBe("2.1.0");
  });

  it("exits with code 1 on warn-tier baseline regressions when --fail-on-regression is set", async () => {
    const repo = createFixtureRepo({
      "src/styles/global.css": ":root { --primary: #ff5500; }\n",
      "src/App.tsx": [
        "export function App() {",
        "  return (",
        "    <div>",
        '      <span className="text-[11px]">1</span>',
        '      <span className="text-[11px]">2</span>',
        '      <span className="text-[11px]">3</span>',
        '      <span className="text-[11px]">4</span>',
        '      <span className="text-[11px]">5</span>',
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
    });

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
      logs.push(String(msg ?? ""));
    });

    await runCli(["node", "kanon", "check", "--cwd", repo, "--update-baseline"]);
    expect(process.exitCode).toBeUndefined();

    // Add a 6th occurrence of the baselined warn-tier arbitrary value
    writeFileSync(
      path.join(repo, "src/App.tsx"),
      [
        "export function App() {",
        "  return (",
        "    <div>",
        '      <span className="text-[11px]">1</span>',
        '      <span className="text-[11px]">2</span>',
        '      <span className="text-[11px]">3</span>',
        '      <span className="text-[11px]">4</span>',
        '      <span className="text-[11px]">5</span>',
        '      <span className="text-[11px]">6</span>',
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
      "utf8",
    );

    // Without --fail-on-regression, warn-tier regression still exits 0
    logs.length = 0;
    await runCli(["node", "kanon", "check", "--cwd", repo, "--json"]);
    expect(process.exitCode).toBeUndefined();
    const warnReport = CheckReportSchema.parse(JSON.parse(logs.join("\n")));
    expect(warnReport.summary.regressions).toBe(1);
    expect(warnReport.diagnostics[0]?.newLocations).toHaveLength(1);

    // With --fail-on-regression, warn-tier regression exits 1 and emits valid SARIF 2.1.0 spans
    logs.length = 0;
    process.exitCode = undefined;
    await runCli(["node", "kanon", "check", "--cwd", repo, "--fail-on-regression", "--json"]);
    expect(process.exitCode).toBe(1);
    const strictReport = CheckReportSchema.parse(JSON.parse(logs.join("\n")));
    expect(strictReport.summary.regressions).toBe(1);
    const regDiag = strictReport.diagnostics[0];
    expect(regDiag?.endLine).toBe(regDiag?.line);

    logs.length = 0;
    process.exitCode = undefined;
    await runCli(["node", "kanon", "check", "--cwd", repo, "--fail-on-regression", "--sarif"]);
    expect(process.exitCode).toBe(1);
    const regSarif = JSON.parse(logs.join("\n")) as {
      runs: Array<{
        results: Array<{
          locations: Array<{
            physicalLocation: {
              region: {
                startLine: number;
                startColumn?: number;
                endLine?: number;
                endColumn?: number;
              };
            };
          }>;
        }>;
      }>;
    };
    const regRegion = regSarif.runs[0]?.results[0]?.locations[0]?.physicalLocation.region;
    expect(regRegion?.startLine).toBe(9);
    expect(regRegion?.endLine).toBe(9);
    expect((regRegion?.endColumn ?? 0) > (regRegion?.startColumn ?? 0)).toBe(true);
  });

  it("refuses to overwrite files outside workspace boundary via symlinked .kanon targets", async () => {
    const parent = mkdtempSync(path.join(os.tmpdir(), "kanon-cli-sec-"));
    tempDirs.push(parent);
    const victimFile = path.join(parent, "victim.txt");
    writeFileSync(victimFile, "ORIGINAL_CONTENT\n", "utf8");

    const repo = path.join(parent, "repo");
    mkdirSync(path.join(repo, "src/styles"), { recursive: true });
    mkdirSync(path.join(repo, ".kanon"), { recursive: true });
    writeFileSync(path.join(repo, "src/styles/global.css"), ":root { --primary: #111; }\n", "utf8");
    writeFileSync(
      path.join(repo, "src/App.tsx"),
      'export function App() { return <div style={{ color: "var(--primary)" }} />; }\n',
      "utf8",
    );

    let symlinkCreated = false;
    try {
      symlinkSync(victimFile, path.join(repo, ".kanon/baseline.json"), "file");
      symlinkCreated = true;
    } catch {
      // Windows hosts without symlink privilege skip gracefully
    }
    if (!symlinkCreated) {
      return;
    }

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
      logs.push(String(msg ?? ""));
    });

    await runCli(["node", "kanon", "check", "--cwd", repo, "--update-baseline", "--json"]);
    expect(process.exitCode).toBe(2);
    const errReport = ErrorReportSchema.parse(JSON.parse(logs.join("\n")));
    expect(errReport.error.code).toBe("KANON_RUNTIME_ERROR");
    expect(readFileSync(victimFile, "utf8")).toBe("ORIGINAL_CONTENT\n");
  });
});
