import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { AutopsyReportSchema, KANON_PATHS } from "@kanon-ui/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "./index.js";

const tempDirs: string[] = [];

function createFixtureRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kanon-cli-v2-"));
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

describe("kanon cli v2 commands", () => {
  it("runs equip, architect, canon list/verify, unlock/relock, hook, autopsy, and unequip end-to-end", async () => {
    const repo = createFixtureRepo({
      "package.json": JSON.stringify({
        name: "desktop-fixture",
        dependencies: { electron: "^35.0.0" },
        devDependencies: { "kanon-ui": "^0.2.0" },
      }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
      ".mcp.json": JSON.stringify({
        mcpServers: {
          existingUserServer: { command: "node", args: ["server.js"] },
        },
      }),
      "src/styles/global.css": '@import "tailwindcss";\n',
      "src/components/ui/button.tsx":
        "export function Button(props: { onClick?: () => void; children?: unknown }) { return <button {...props} />; }\n",
    });

    const logs: string[] = [];
    const stderrChunks: string[] = [];
    vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
      logs.push(String(msg ?? ""));
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    });

    // 1. `kanon equip` infers desktop-app from electron, compiles macos-vibrancy, and preserves existingUserServer
    await runCli(["node", "kanon", "equip", "--cwd", repo, "--canon", "macos-vibrancy", "--json"]);
    expect(process.exitCode).toBeUndefined();
    const equipPayload = JSON.parse(logs.join("\n")) as {
      surface: string;
      canon: string;
      npxFlag: string;
    };
    expect(equipPayload.surface).toBe("desktop-app");
    expect(equipPayload.canon).toBe("macos-vibrancy");
    expect(equipPayload.npxFlag).toBe("--no-install");

    const mcpJson = JSON.parse(readFileSync(path.join(repo, ".mcp.json"), "utf8")) as {
      mcpServers: Record<string, unknown>;
    };
    expect(mcpJson.mcpServers["existingUserServer"]).toBeDefined();
    expect(mcpJson.mcpServers["kanon"]).toBeDefined();
    expect(existsSync(path.join(repo, ".claude/settings.json"))).toBe(true);
    expect(existsSync(path.join(repo, ".agents/skills/kanon/SKILL.md"))).toBe(true);
    expect(existsSync(path.join(repo, KANON_PATHS.blueprint))).toBe(true);

    // 2. Write a clean DesktopWindowShell app and verify `kanon hook` emits 0 bytes on stdout/stderr
    writeFileSync(
      path.join(repo, "src/App.tsx"),
      [
        "import { DesktopWindowShell } from '@/components/kanon/desktop-window-shell';",
        "import { Button } from '@/components/ui/button';",
        "export function App({ onSync }: { onSync: () => void }) {",
        "  return (",
        "    <DesktopWindowShell>",
        "      <DesktopWindowShell.Titlebar trailing={<Button onClick={onSync}>Sync</Button>} />",
        "      <DesktopWindowShell.Body>",
        "        <DesktopWindowShell.Sidebar>Nav</DesktopWindowShell.Sidebar>",
        "        <DesktopWindowShell.Canvas>Main</DesktopWindowShell.Canvas>",
        "      </DesktopWindowShell.Body>",
        "      <DesktopWindowShell.StatusBar>OK</DesktopWindowShell.StatusBar>",
        "    </DesktopWindowShell>",
        "  );",
        "}",
      ].join("\n"),
      "utf8",
    );

    logs.length = 0;
    stderrChunks.length = 0;
    await runCli([
      "node",
      "kanon",
      "hook",
      "--cwd",
      repo,
      "--stdin-payload",
      JSON.stringify({ tool_input: { file_path: "src/App.tsx" } }),
    ]);
    expect(process.exitCode).toBeUndefined();
    expect(logs).toEqual([]);
    expect(stderrChunks).toEqual([]);

    // 3. Tamper with locked shell -> `kanon hook` blocks with exitCode 2 and concise stderr message
    const shellAbs = path.join(repo, "src/components/kanon/desktop-window-shell.tsx");
    const originalShell = readFileSync(shellAbs, "utf8");
    writeFileSync(shellAbs, originalShell.replace("overflow-hidden", "overflow-visible"), "utf8");

    stderrChunks.length = 0;
    await runCli([
      "node",
      "kanon",
      "hook",
      "--cwd",
      repo,
      "--stdin-payload",
      JSON.stringify({ file_path: "src/components/kanon/desktop-window-shell.tsx" }),
    ]);
    expect(process.exitCode).toBe(2);
    expect(stderrChunks.join("")).toContain("kanon/shell-tamper");

    // 4. `kanon unlock` -> human escape hatch clears `shell-tamper`, and `--relock` reseals new hash
    process.exitCode = undefined;
    logs.length = 0;
    await runCli(["node", "kanon", "unlock", "--cwd", repo, "--json"]);
    expect(process.exitCode).toBeUndefined();

    process.exitCode = undefined;
    logs.length = 0;
    await runCli(["node", "kanon", "unlock", "--cwd", repo, "--relock", "--json"]);
    expect(process.exitCode).toBeUndefined();

    // Restore canonical shell via `architect --restore-shells`
    logs.length = 0;
    await runCli(["node", "kanon", "architect", "--cwd", repo, "--restore-shells", "--json"]);
    expect(process.exitCode).toBeUndefined();

    // 5. `kanon canon list` and `kanon canon verify`
    logs.length = 0;
    await runCli(["node", "kanon", "canon", "list", "--cwd", repo, "--json"]);
    const canonList = JSON.parse(logs.join("\n")) as {
      activeLockedCanon: string;
      builtins: Array<{ id: string }>;
    };
    expect(canonList.activeLockedCanon).toBe("macos-vibrancy");
    expect(canonList.builtins).toHaveLength(4);

    logs.length = 0;
    await runCli(["node", "kanon", "canon", "verify", "--cwd", repo, "--json"]);
    const verifyCanon = JSON.parse(logs.join("\n")) as { valid: boolean };
    expect(verifyCanon.valid).toBe(true);

    // 6. `kanon autopsy --json --svg`
    logs.length = 0;
    await runCli([
      "node",
      "kanon",
      "autopsy",
      "--cwd",
      repo,
      "--svg",
      ".kanon/.cache/card.svg",
      "--json",
    ]);
    const autopsyReport = AutopsyReportSchema.parse(JSON.parse(logs.join("\n")));
    expect(autopsyReport.grade).toBe("S");
    expect(existsSync(path.join(repo, ".kanon/.cache/card.svg"))).toBe(true);

    // 7. `kanon unequip` removes Kanon MCP/hooks while keeping existingUserServer intact
    logs.length = 0;
    await runCli(["node", "kanon", "unequip", "--cwd", repo, "--json"]);
    const mcpAfter = JSON.parse(readFileSync(path.join(repo, ".mcp.json"), "utf8")) as {
      mcpServers: Record<string, unknown>;
    };
    expect(mcpAfter.mcpServers["existingUserServer"]).toBeDefined();
    expect(mcpAfter.mcpServers["kanon"]).toBeUndefined();

    // 8. `kanon equip --dry-run` previews planned files without writing them
    const dryRepo = createFixtureRepo({
      "package.json": JSON.stringify({ name: "dry-fixture" }),
      "src/styles/global.css": '@import "tailwindcss";\n',
    });
    logs.length = 0;
    await runCli(["node", "kanon", "equip", "--cwd", dryRepo, "--dry-run", "--json"]);
    const dryPayload = JSON.parse(logs.join("\n")) as { dryRun: boolean; wiredFiles: string[] };
    expect(dryPayload.dryRun).toBe(true);
    expect(dryPayload.wiredFiles).toContain(".mcp.json");
    expect(dryPayload.wiredFiles).toContain(".claude/settings.json");
    expect(existsSync(path.join(dryRepo, ".mcp.json"))).toBe(false);

    // 9. `kanon verify` rejects file:// URLs with KANON_UNSAFE_URL and exitCode 2
    logs.length = 0;
    process.exitCode = undefined;
    await runCli(["node", "kanon", "verify", "file:///etc/passwd", "--cwd", repo, "--json"]);
    expect(process.exitCode).toBe(2);
    expect(logs.join("\n")).toContain("KANON_UNSAFE_URL");
  });
});
