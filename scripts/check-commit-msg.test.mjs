import { describe, expect, it } from "vitest";
import { validateCommitMessage } from "./check-commit-msg.mjs";

describe("validateCommitMessage", () => {
  it("accepts valid English conventional commits", () => {
    expect(validateCommitMessage("feat(scanner): detect shadow css classes").ok).toBe(true);
    expect(validateCommitMessage("chore: initialize monorepo tooling").ok).toBe(true);
    expect(validateCommitMessage("fix(cli)!: enforce non-zero exit on errors").ok).toBe(true);
  });

  it("allows standard git merge and revert commits", () => {
    expect(validateCommitMessage("Merge pull request #12 from kanon/feat-scan").ok).toBe(true);
    expect(validateCommitMessage('Revert "feat: add rule"').ok).toBe(true);
  });

  it("rejects non-English characters, uppercase subjects, trailing periods, and long headers", () => {
    expect(validateCommitMessage("feat(cli): 新增扫描命令").ok).toBe(false);
    expect(validateCommitMessage("feat(cli): Add scanner").ok).toBe(false);
    expect(validateCommitMessage("feat(cli): add scanner.").ok).toBe(false);
    expect(
      validateCommitMessage(
        "feat(scanner): add an overly verbose commit header that easily exceeds seventy two characters",
      ).ok,
    ).toBe(false);
  });
});
