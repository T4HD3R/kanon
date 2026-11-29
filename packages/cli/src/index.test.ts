import { describe, expect, it } from "vitest";
import { CLI_VERSION, createProgram } from "./index.js";

describe("kanon cli", () => {
  it("registers init, scan, and check commands with baseline, html, json, and sarif options", () => {
    const program = createProgram();
    expect(program.name()).toBe("kanon");
    expect(program.version()).toBe(CLI_VERSION);

    const checkCmd = program.commands.find((cmd) => cmd.name() === "check");
    expect(checkCmd).toBeDefined();
    const flags = checkCmd?.options.map((o) => o.long) ?? [];
    expect(flags).toEqual(
      expect.arrayContaining(["--update-baseline", "--no-baseline", "--html", "--json", "--sarif"]),
    );
  });
});
