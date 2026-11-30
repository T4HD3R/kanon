import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { CheckReportSchema, KANON_PATHS } from "@kanon-ui/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProgram, getCliVersion } from "./index.js";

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
        "--html",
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
});
