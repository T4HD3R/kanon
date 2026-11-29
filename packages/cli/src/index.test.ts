import { describe, expect, it } from "vitest";
import { CLI_VERSION, createProgram } from "./index.js";

describe("kanon cli", () => {
  it("registers the scan subcommand and version", () => {
    const program = createProgram();
    expect(program.name()).toBe("kanon");
    expect(program.version()).toBe(CLI_VERSION);
    expect(program.commands.map((cmd) => cmd.name())).toContain("scan");
  });
});
