import { describe, expect, it } from "vitest";
import { CLI_VERSION, createProgram } from "./index.js";

describe("kanon cli", () => {
  it("registers init, scan, sync, and check commands with baseline, html, json, and sarif options", () => {
    const program = createProgram();
    expect(program.name()).toBe("kanon");
    expect(program.version()).toBe(CLI_VERSION);

    const names = program.commands.map((cmd) => cmd.name());
    expect(names).toEqual(expect.arrayContaining(["init", "scan", "sync", "check"]));

    const syncCmd = program.commands.find((cmd) => cmd.name() === "sync");
    expect(syncCmd?.options.map((o) => o.long)).toEqual(
      expect.arrayContaining(["--init-block", "--json"]),
    );

    const checkCmd = program.commands.find((cmd) => cmd.name() === "check");
    expect(checkCmd).toBeDefined();
    const flags = checkCmd?.options.map((o) => o.long) ?? [];
    expect(flags).toEqual(
      expect.arrayContaining(["--update-baseline", "--no-baseline", "--html", "--json", "--sarif"]),
    );
  });
});
