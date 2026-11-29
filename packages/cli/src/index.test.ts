import { describe, expect, it } from "vitest";
import { CLI_VERSION, createProgram } from "./index.js";

describe("kanon cli", () => {
  it("registers init, scan, and check commands with version", () => {
    const program = createProgram();
    expect(program.name()).toBe("kanon");
    expect(program.version()).toBe(CLI_VERSION);
    const names = program.commands.map((cmd) => cmd.name());
    expect(names).toEqual(expect.arrayContaining(["init", "scan", "check"]));
  });
});
